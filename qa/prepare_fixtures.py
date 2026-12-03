"""Prepare immutable upstream project fixtures under qa/.local, without running them."""

from __future__ import annotations

import hashlib
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath


QA = Path(__file__).resolve().parent
CACHE = QA / ".local"
SCRIPTS = QA.parent / ".agents/skills/software-copyright-materials/scripts"

LONG_FILES = {
    "datasette/app.py": "SQLite 项目的 Web 应用入口和路由分发。",
    "datasette/views/index.py": "数据集列表及入口。",
    "datasette/views/database.py": "查看数据库和执行查询。",
    "datasette/views/table.py": "表格浏览、排序和筛选。",
    "datasette/views/row.py": "单行详情。",
    "datasette/views/base.py": "数据交换和页面渲染通用逻辑。",
    "datasette/database.py": "SQLite 数据查询执行与连接管理。",
}

# repo, commit, archive digest, subtree, local project name
FIXTURES = [
    ("pallets/flask", "2c1b30d0503cfb064f1cb252e6614a06915a362a",
     "1ad3912b202fcbf4398d5cf395ea3ef0769d1a7c5d87208af9c003268c9abd50",
     "examples/tutorial", "short-flaskr"),
    ("simonw/datasette", "6a141467f9f8b05c84bc00c10e157962e3e43960",
     "8b181889e5ccf3aa9e228b67953be2fd93c227f418d7477bc12029aca4100a38",
     "", "long-datasette"),
]


def download(repo: str, commit: str, digest: str) -> Path:
    downloads = CACHE / "downloads"
    downloads.mkdir(parents=True, exist_ok=True)
    path = downloads / (repo.split("/")[1] + ".zip")
    if not path.exists():
        url = f"https://codeload.github.com/{repo}/zip/{commit}"
        with tempfile.NamedTemporaryFile(dir=downloads, delete=False) as pending:
            temp_path = Path(pending.name)
        try:
            with urllib.request.urlopen(url, timeout=60) as response, temp_path.open("wb") as out:
                shutil.copyfileobj(response, out)
            if hashlib.sha256(temp_path.read_bytes()).hexdigest() != digest:
                raise ValueError(f"Unexpected archive content: {url}")
            temp_path.replace(path)
        finally:
            temp_path.unlink(missing_ok=True)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Cached archive differs from pinned SHA-256: {path}")
    return path


def prepare(repo: str, commit: str, digest: str, subtree: str, name: str) -> None:
    archive = download(repo, commit, digest)
    prefix = PurePosixPath(f"{repo.split('/')[1]}-{commit}") / subtree
    dest = CACHE / "projects" / name
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as bundle:
        for entry in bundle.infolist():
            member = PurePosixPath(entry.filename)
            if entry.is_dir() or not member.is_relative_to(prefix):
                continue
            target = dest / member.relative_to(prefix)
            if not target.resolve().is_relative_to(dest.resolve()):
                raise ValueError(f"Invalid fixture path: {member}")
            data = bundle.read(entry)
            if target.exists():
                if target.read_bytes() != data:
                    raise ValueError(f"Local fixture changed; use a separate clean checkout: {target}")
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
    candidate_dir = CACHE / "inventory" / name
    subprocess.run([
        sys.executable, "-B", str(SCRIPTS / "propose_code_selection.py"),
        "--project", str(dest), "--out-dir", str(candidate_dir),
    ], check=True)
    print(f"Project: {dest}")


if __name__ == "__main__":
    for fixture in FIXTURES:
        prepare(*fixture)
