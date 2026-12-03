"""Keep a project request and its set of published files consistent across processes."""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile

STATE = "工作台.json"
DRAFT = "草稿"
SHOTS = "截图"
FINAL = "正式资料"
METHOD_RECORD = "截图方式确认.json"


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode()).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def plain(path):
    """Reject Windows reparse points as well as POSIX symlinks, including broken ones."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return path
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise ValueError(f"材料目录包含链接，请使用普通文件或目录：{path.name}")
    return path


def target(root, relative):
    rel = Path(relative)
    if (not rel.parts or rel.anchor or ".." in rel.parts or
            any(":" in part or part in (".", "..") for part in rel.parts)):
        raise ValueError("材料文件路径无效。")
    path = root
    for part in rel.parts:
        path = plain(path / part)
    return path


def managed_file(rel):
    parts = Path(rel).parts
    return (parts in [(STATE,), (METHOD_RECORD,)] or
            len(parts) == 2 and parts[0] in (DRAFT, SHOTS, FINAL) or
            len(parts) == 3 and parts[:2] == (FINAL, "预览"))


def files(folder):
    if not folder.exists():
        return []
    result = []
    for directory, dirs, names in os.walk(folder):
        for name in dirs + names:
            p = plain(Path(directory) / name)
            if not p.is_dir():
                if not p.is_file():
                    raise ValueError(f"材料目录中包含特殊文件：{name}")
                result.append(p)
    return result


def checksum(path):
    if not path.exists():
        return None
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(block)
    return hasher.hexdigest()


def recover(workdir, control):
    transaction = plain(control / "transaction")
    journal = plain(transaction / "journal.json")
    if journal.exists():
        backup = plain(transaction / "backup")
        for relative, old_digest, new_digest in read(journal):
            if not managed_file(relative):
                raise ValueError("材料写入恢复记录无效。")
            dest = target(workdir, relative)
            # Undo only our own installed version, preserving later external edits.
            if checksum(dest) != new_digest:
                continue
            if old_digest is not None:
                original = target(backup, relative)
                if original.is_file():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(original, dest)
            else:
                dest.unlink(missing_ok=True)
        journal.unlink()
    if transaction.exists():
        files(transaction)  # do not recurse through directory links
        shutil.rmtree(transaction)


@contextlib.contextmanager
def locked(workdir):
    plain(workdir).mkdir(exist_ok=True)
    control = plain(workdir / ".studio")
    control.mkdir(exist_ok=True)
    lock = plain(control / "工作台.lock")
    with lock.open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            except OSError as exc:
                raise ValueError("项目正在处理其他请求，请稍后重试。") from exc
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            recover(workdir, control)
            yield control
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


@contextlib.contextmanager
def staging(workdir, control, *, track_final=False):
    with tempfile.TemporaryDirectory(dir=control, prefix="准备-") as tmp:
        stage = Path(tmp)
        baseline = {STATE: checksum(plain(workdir / STATE))}
        if track_final:
            for file in files(plain(workdir / FINAL)):
                baseline[file.relative_to(workdir).as_posix()] = checksum(file)
        for dirname in (DRAFT, SHOTS):
            src = plain(workdir / dirname)
            (stage / dirname).mkdir()
            for file in files(src):
                dest = stage / file.relative_to(workdir)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(file, dest)
                baseline[file.relative_to(workdir).as_posix()] = checksum(dest)
        record = plain(workdir / METHOD_RECORD)
        if record.is_file():
            shutil.copyfile(record, stage / METHOD_RECORD)
            baseline[METHOD_RECORD] = checksum(stage / METHOD_RECORD)
        yield stage, baseline


def publish(workdir, control, stage, baseline, removals=()):
    """Back up only replaced files, so unrelated files and previous good exports survive."""
    replacements = {}
    for file in files(stage):
        relative = file.relative_to(stage).as_posix()
        if not managed_file(relative):
            continue
        new_digest = checksum(file)
        if new_digest != baseline.get(relative):
            replacements[relative] = (file, new_digest)
    for relative in removals:
        if not managed_file(relative):
            raise ValueError("材料清理记录中的路径无效。")
        if relative not in replacements and baseline.get(relative) is not None:
            replacements[relative] = (None, None)
    if not replacements:
        return
    transaction = control / "transaction"
    transaction.mkdir()
    backup = transaction / "backup"
    entries = []
    try:
        for rel, (_, new_digest) in replacements.items():
            dest = target(workdir, rel)
            old_digest = baseline.get(rel)
            if checksum(dest) != old_digest:
                raise ValueError(f"材料已被其他程序修改，请重新加载后重试：{rel}")
            entries.append([rel, old_digest, new_digest])
            if old_digest is not None:
                original = backup / rel
                original.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(dest, original)
                if checksum(original) != old_digest:
                    raise ValueError(f"材料已被其他程序修改，请重新加载后重试：{rel}")
        pending = transaction / "journal.tmp"
        write(pending, entries)
        os.replace(pending, transaction / "journal.json")
        for rel, (source, _) in replacements.items():
            dest = target(workdir, rel)
            if checksum(dest) != baseline.get(rel):
                raise ValueError(f"材料已被其他程序修改，请重新加载后重试：{rel}")
            if source is None:
                dest.unlink()
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                os.replace(source, dest)
        (transaction / "journal.json").unlink()
    finally:
        recover(workdir, control)
