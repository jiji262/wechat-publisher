"""用独立的临时目录验证排版卡和实验任务，不访问外网。"""
import json
import os
import struct
import subprocess
import sys
from pathlib import Path

CLI = Path(__file__).resolve().parents[1] / "scripts" / "article_browser.py"
PNG = b"\x89PNG\r\n\x1a\n"


def invoke(*args, env=None, stdin=""):
    return subprocess.run(
        [sys.executable, "-B", str(CLI), *map(str, args)],
        env={**os.environ, **(env or {})}, input=stdin, capture_output=True, text=True, timeout=45,
    )


def test_preflight_starts_only_the_sandboxed_headless_shell():
    result = invoke("check", env={"DEBUG": "pw:browser"})
    assert result.returncode == 0, result.stderr
    launches = [line for line in result.stderr.splitlines() if "<launching>" in line]
    assert len(launches) == 1
    assert "headless_shell" in launches[0]
    assert "--no-sandbox" not in launches[0]


def test_missing_shell_fails_without_running_the_experiment(tmp_path):
    marker = tmp_path / "started"
    task = tmp_path / "case.py"
    task.write_text(f"from pathlib import Path\nPath({str(marker)!r}).touch()\n")
    scratch = tmp_path / "scratch"
    scratch.mkdir()
    result = invoke("run", task, env={"PLAYWRIGHT_BROWSERS_PATH": str(tmp_path), "TMPDIR": str(scratch)})
    assert result.returncode != 0
    assert "Playwright" in result.stderr and "Headless Shell" in result.stderr
    assert not marker.exists()
    assert list(scratch.iterdir()) == []


def test_shot_preserves_scale_and_previous_file_on_error(tmp_path):
    html = tmp_path / "含 空格.html"
    html.write_text("<meta charset=utf-8><h1>实测</h1>")
    out = tmp_path / "结果.png"
    result = invoke("shot", html, out, "--width", 320, "--height", 180)
    assert result.returncode == 0, result.stderr
    data = out.read_bytes()
    assert data.startswith(PNG)
    assert struct.unpack(">II", data[16:24]) == (640, 360)
    assert invoke("shot", tmp_path / "missing.html", out).returncode != 0
    assert out.read_bytes() == data


def test_batch_isolates_storage_between_cards(tmp_path):
    first, second = tmp_path / "first.html", tmp_path / "second.html"
    first.write_text("<script>localStorage.setItem('state', 'red')</script>")
    second.write_text("<body><script>document.body.style.background=localStorage.state || 'white'</script>")
    cards = [dict(source=str(h), output=str(h.with_suffix(".png")), width=80, height=80)
             for h in (first, second)]
    result = invoke("batch", stdin="".join(json.dumps(card) + "\n" for card in cards))
    assert result.returncode == 0, result.stderr
    assert first.with_suffix(".png").read_bytes() == second.with_suffix(".png").read_bytes()


def test_experiment_runs_in_headless_shell_and_propagates_errors(tmp_path):
    case = tmp_path / "case.py"
    case.write_text(
        "def run(context):\n"
        "    page = context.new_page()\n"
        "    page.set_content('<button>ok</button>')\n"
        "    page.get_by_role('button').click()\n"
        "    raise RuntimeError('实验主动中止')\n"
    )
    result = invoke("run", case)
    assert result.returncode != 0
    assert "Headless Shell" in result.stderr
    assert "实验主动中止" in result.stderr
