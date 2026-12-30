"""本地排版卡和浏览器实验入口。默认只用当前 Playwright 配套的 Headless Shell。"""
import argparse
import importlib.util
import json
import math
import os
import runpy
import shutil
import sys
import tempfile
from contextlib import closing, contextmanager
from importlib.metadata import version
from pathlib import Path

TIMEOUT_MS = 25_000
DEFAULT_WIDTH, DEFAULT_HEIGHT, DEFAULT_SCALE = 1080, 1350, 2
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def select_python():
    """默认解释器缺包时尝试 PATH 上 Playwright 同目录的 Python，不改变调用方环境。"""
    if importlib.util.find_spec("playwright"):
        return
    cli = shutil.which("playwright")
    if cli:
        python = Path(cli).with_name("python3")
        if python.is_file() and not python.samefile(sys.executable):
            os.execv(python, [str(python), "-B", __file__, *sys.argv[1:]])
    raise RuntimeError("找不到 Playwright，请使用已安装 Playwright 和 Headless Shell 的 Python")


@contextmanager
def isolated_driver():
    from playwright.sync_api import sync_playwright

    # 驱动在检查浏览器路径前就会创建目录。让失败启动和异常退出也能回收。
    with tempfile.TemporaryDirectory(prefix="mp-browser-") as scratch:
        previous = os.environ.get("TMPDIR")
        os.environ["TMPDIR"] = scratch
        try:
            with sync_playwright() as driver:
                yield driver
        finally:
            if previous is None:
                os.environ.pop("TMPDIR", None)
            else:
                os.environ["TMPDIR"] = previous


@contextmanager
def launch(driver, system_chrome):
    options = {"channel": "chrome"} if system_chrome else {}
    try:
        browser = driver.chromium.launch(headless=True, chromium_sandbox=True, timeout=TIMEOUT_MS, **options)
    except Exception as exc:
        target = "系统 Chrome" if system_chrome else "配套的 Headless Shell"
        raise RuntimeError(f"{sys.executable} 的 Playwright 无法启动{target}，已停止，不切换浏览器。\n{exc}") from exc
    with closing(browser):
        yield browser


def write_png(output, data):
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError("浏览器未返回 PNG")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as folder:
        temp = Path(folder) / "card.png"
        temp.write_bytes(data)
        temp.replace(output)


def shot(browser, source, output, *, width, height, scale=DEFAULT_SCALE):
    html, png = Path(source).resolve(strict=True), Path(output)
    if not html.is_file() or png.suffix.lower() != ".png" or png.resolve() == html:
        raise ValueError("需要本地 HTML 文件和独立的 .png 输出路径")
    if width <= 0 or height <= 0 or not math.isfinite(scale) or scale <= 0:
        raise ValueError("宽、高和倍率必须为正数")
    viewport = {"width": width, "height": height}
    with closing(browser.new_context(viewport=viewport, device_scale_factor=scale)) as context:
        context.set_default_timeout(TIMEOUT_MS)
        page = context.new_page()
        page.goto(html.as_uri())
        data = page.screenshot(type="png", scale="device")
    write_png(png, data)


def batch(browser):
    # 每个输入行是一张卡，失败即退出，调用方不会误用上一次的图。
    for line in sys.stdin:
        shot(browser, **json.loads(line))
        print("ok", flush=True)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    card = sub.add_parser("shot", help="将一张本地 HTML 排版卡截为 PNG")
    card.add_argument("source")
    card.add_argument("output")
    card.add_argument("--width", type=int, default=DEFAULT_WIDTH)
    card.add_argument("--height", type=int, default=DEFAULT_HEIGHT)
    card.add_argument("--scale", type=float, default=DEFAULT_SCALE)
    sub.add_parser("batch", help="从标准输入逐行接收 JSON 格式的截图参数")
    check = sub.add_parser("check", help="检查当前环境能否启动和渲染")
    run = sub.add_parser("run", help="预检通过后运行本地实验脚本的 run(context)")
    for action in (check, run):
        action.add_argument("--system-chrome", action="store_true", help="明确要求测试正式版 Chrome 时使用")
    run.add_argument("script", type=Path)
    run.add_argument("args", nargs=argparse.REMAINDER)
    return parser.parse_args()


def probe_page(browser):
    with closing(browser.new_context()) as probe:
        probe.set_default_timeout(TIMEOUT_MS)
        page = probe.new_page()
        page.set_content("<p>ok</p>")
        if page.locator("p").inner_text() != "ok":
            raise RuntimeError("页面未正确加载")


def experiment(browser, args):
    # 在执行实验代码前实际打开页面，捕获二进制缺失、启动或沙箱错误。
    try:
        probe_page(browser)
    except Exception as exc:
        raise RuntimeError(f"浏览器预检失败，实验未执行。请检查当前沙箱是否允许浏览器启动。{exc}") from exc
    target = "Google Chrome" if args.system_chrome else "Headless Shell"
    print(f"{sys.executable} · Playwright {version('playwright')} · {target} {browser.version}", file=sys.stderr)
    if args.action == "check":
        return
    script = args.script.resolve(strict=True)
    sys.argv = [str(script), *args.args]
    sys.path.insert(0, str(script.parent))
    task = runpy.run_path(str(script)).get("run")
    if not callable(task):
        raise ValueError("实验脚本需定义 run(context)")
    with closing(browser.new_context()) as context:
        context.set_default_timeout(TIMEOUT_MS)
        task(context)


def main():
    args = parse_args()
    select_python()

    with isolated_driver() as driver, launch(driver, getattr(args, "system_chrome", False)) as browser:
        if args.action == "batch":
            batch(browser)
        elif args.action == "shot":
            shot(browser, args.source, args.output, width=args.width, height=args.height, scale=args.scale)
        else:
            experiment(browser, args)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"浏览器任务失败：{error}")
