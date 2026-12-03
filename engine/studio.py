"""UTF-8, one-request material worker for the SoftReg Studio desktop shell."""
from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys

ENGINE = Path(__file__).resolve().parent
SCRIPTS = ENGINE.parent / ".agents/skills/software-copyright-materials/scripts"
sys.path[:0] = [str(ENGINE), str(SCRIPTS)]

from material_session import Session
import source_material
from storage import locked

ACTIONS = {"material.load", "material.update", "material.evidence", "material.confirm",
           "material.screenshots", "material.preflight", "material.export"}


def handle(request):
    if not isinstance(request, dict) or request.get("action") not in ACTIONS:
        raise ValueError("未知的材料操作。")
    value = request.get("project")
    if not isinstance(value, str) or not Path(value).is_absolute() or not Path(value).is_dir():
        raise ValueError("请选择有效的本机项目目录。")
    project = Path(value).resolve(strict=True)
    action = request["action"]
    payload = request.get("payload", {})
    if not isinstance(payload, dict):
        raise ValueError("请求参数应为 JSON 对象。")
    workdir = project / "软件著作权申请资料"
    with locked(workdir) as control:
        session = Session(project, workdir, control)
        if action == "material.load":
            return session.view()
        if action == "material.evidence":
            return source_material.evidence(project, session.inventory, payload.get("paths"))
        if action == "material.preflight":
            return session.preflight()
        if action == "material.export":
            return session.export()
        return session.change(action, payload)


def main():
    try:
        request = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))
        # Some upstream tools print diagnostics. stdout is exclusively our JSON protocol.
        with contextlib.redirect_stdout(io.StringIO()):
            data = handle(request)
        response = {"ok": True, "data": data}
    except subprocess.TimeoutExpired:
        response = {"ok": False, "error": "材料工具处理超时，已停止当前请求。"}
    except (SystemExit, Exception) as exc:
        response = {"ok": False, "error": f"材料处理失败。{exc}"}
    sys.stdout.buffer.write(json.dumps(response, ensure_ascii=False, allow_nan=False).encode("utf-8"))


if __name__ == "__main__":
    main()
