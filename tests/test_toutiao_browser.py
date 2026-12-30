"""
头条浏览器侧的测试:真跑 `bun toutiao_cdp.ts`,只把 ego-browser 换成假的,不开浏览器、不联网。

这个文件覆盖:
- 选哪个浏览器(装了 ego lite 就用 ego,配置优先,出错不换另一个)
- 没登录时把登录页交给用户,自己停下
- ego 的 page.evaluate 只等 15 秒,慢请求不能因此误报失败
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "scripts/toutiao_cdp.ts"
FAKE_EGO = ROOT / "tests/fixtures/fake_ego_browser.ts"
BUN = shutil.which("bun")
LOGIN_SPACE = "头条登录（Profile 1）"

pytestmark = pytest.mark.skipif(BUN is None, reason="没装 bun")


def _executable(path, body):
    path.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
    path.chmod(0o755)


class Cli:
    """只看得到自己 bin 目录的 toutiao_cdp.ts:里面有没有 ego-browser 由测试决定。"""

    def __init__(self, tmp_path):
        self.tmp = tmp_path
        self.bin = tmp_path / "bin"
        self.bin.mkdir()
        (self.bin / "bun").symlink_to(BUN)
        self.events_file = tmp_path / "events.jsonl"
        self.chrome_ran = tmp_path / "chrome-ran"
        _executable(tmp_path / "chrome", f'touch "{self.chrome_ran}"')
        self.stderr = ""

    def install_ego(self):
        _executable(self.bin / "ego-browser", f'exec bun "{FAKE_EGO}"')
        return self

    def run(self, command, payload=None, *, scene=None, **env):
        proc = subprocess.run(
            [BUN, str(CLI), command],
            input=json.dumps(payload or {}),
            env={"PATH": f"{self.bin}:/usr/bin:/bin", "HOME": str(self.tmp), "TMPDIR": str(self.tmp),
                 "TOUTIAO_CHROME_PATH": str(self.tmp / "no-such-chrome"),
                 "FAKE_EGO": json.dumps(scene or {}), "FAKE_EGO_EVENTS": str(self.events_file), **env},
            cwd=self.tmp, capture_output=True, text=True, timeout=60,
        )
        self.stderr = proc.stderr
        result = json.loads(proc.stdout.strip().splitlines()[-1])
        assert proc.returncode == (0 if result["ok"] else 1)
        return result

    def events(self, kind):
        text = self.events_file.read_text(encoding="utf-8") if self.events_file.exists() else ""
        # 不用 splitlines():正文里的 U+2028 也会被它当成换行
        return [e for e in map(json.loads, filter(None, text.split("\n"))) if kind in e]


@pytest.fixture
def cli(tmp_path):
    return Cli(tmp_path)


@pytest.fixture
def ego(cli):
    return cli.install_ego()


def _draft(**extra):
    return {"title": "一个足够长的标题", "content": "<p>正文</p>", "cover": None, **extra}


# ---------------------------------------------------------------------------
# 选哪个浏览器
# ---------------------------------------------------------------------------

def test_ego_is_used_when_installed(ego):
    result = ego.run("check")
    assert result == {"ok": True, "user": {"id": 7, "name": "测试号"}}
    assert [e["profile"] for e in ego.events("space")] == ["Profile 1"]
    assert "已登录: 测试号" in ego.stderr


def test_configured_ego_profile(ego):
    ego.run("check", TOUTIAO_EGO_PROFILE="Profile 7")
    assert [e["profile"] for e in ego.events("space")] == ["Profile 7"]


def test_chrome_is_used_when_ego_is_absent(cli):
    """没装 ego lite 的人更新后照旧用 Chrome。"""
    assert "TOUTIAO_CHROME_PATH" in cli.run("check")["error"]


def test_configured_chrome_wins(ego):
    assert "TOUTIAO_CHROME_PATH" in ego.run("check", TOUTIAO_BROWSER="chrome")["error"]
    assert ego.events("space") == []


def test_configured_ego_without_ego_installed(cli):
    error = cli.run("publish", _draft(), TOUTIAO_BROWSER="ego")["error"]
    assert "ego lite" in error
    assert "browser: chrome" in error
    assert "草稿箱" not in error             # 根本没开始,别让人去找草稿


def test_unknown_browser(ego):
    assert "firefox" in ego.run("check", TOUTIAO_BROWSER="firefox")["error"]


def test_ego_failure_never_opens_chrome(ego):
    """Chrome 里是另一套登录态,可能是别的账号。"""
    result = ego.run("publish", _draft(), scene={"crash": "Failed to connect to ego lite"},
                     TOUTIAO_CHROME_PATH=str(ego.tmp / "chrome"))
    assert "Failed to connect to ego lite" in result["error"]
    assert "草稿箱" in result["error"]        # 断在哪一步说不清,重跑前先看一眼
    assert not ego.chrome_ran.exists()


def test_missing_ego_profile_says_which_setting_to_change(ego):
    error = ego.run("check", scene={"noSuchProfile": True})["error"]
    assert "Profile 1" in error
    assert "ego_profile" in error


# ---------------------------------------------------------------------------
# 登录
# ---------------------------------------------------------------------------

def test_signed_out_hands_the_login_page_to_the_user(ego):
    result = ego.run("publish", _draft(), scene={"signedOut": True})
    assert result["ok"] is False
    assert "还没登录" in result["error"]
    assert "「头条登录（Profile 1）」" in result["error"]
    assert "只重跑头条" in result["error"]     # 整条重跑,微信会多一份草稿
    assert ego.events("goto")[-1]["goto"].endswith("/auth/page/login")
    assert ego.events("handOff") == [{"handOff": LOGIN_SPACE}]
    # 自己开的关掉,交给用户的留着
    finished = [e["finish"] for e in ego.events("finish")]
    assert len(finished) == 1 and finished != [LOGIN_SPACE]
    assert ego.events("publish") == []


def test_login_page_is_handed_over_even_if_it_fails_to_load(ego):
    """不交出去的话,空间一直占着名字,下次会以为登录页已经开好了。"""
    result = ego.run("check", scene={"signedOut": True, "loginPageDown": True})
    assert LOGIN_SPACE in result["error"]
    assert ego.events("handOff") == [{"handOff": LOGIN_SPACE}]


def test_login_page_already_open_is_not_opened_again(ego):
    result = ego.run("check", scene={"signedOut": True, "openSpaces": [LOGIN_SPACE]})
    assert "还没登录" in result["error"]
    assert f"「{LOGIN_SPACE}」" in result["error"]
    assert "关掉这个空间" in result["error"]       # 里面可能早就不是登录页了
    assert "already exists" not in result["error"]
    assert ego.events("handOff") == []


def test_login_page_of_another_profile_does_not_count(ego):
    """别的 profile 的登录页开着不算,不然用户会登进错的 profile。"""
    ego.run("check", scene={"signedOut": True, "openSpaces": [LOGIN_SPACE]}, TOUTIAO_EGO_PROFILE="Profile 7")
    assert ego.events("handOff") == [{"handOff": "头条登录（Profile 7）"}]
    assert {e["profile"] for e in ego.events("space")} == {"Profile 7"}


def test_network_failure_is_not_mistaken_for_signed_out(ego):
    result = ego.run("check", scene={"offlineTimes": 99})
    assert "登录状态" in result["error"]
    assert "Failed to fetch" in result["error"]
    assert ego.events("handOff") == []


def test_brief_network_failure_is_retried(ego):
    assert ego.run("check", scene={"offlineTimes": 2})["ok"] is True


# ---------------------------------------------------------------------------
# 上传和存草稿
# ---------------------------------------------------------------------------

def test_slow_upload_outlives_the_evaluate_limit(ego, tmp_path):
    picture = tmp_path / "pic.png"
    picture.write_bytes(b"x" * 1234)
    result = ego.run("upload", {"images": [{"key": "./pic.png", "path": "pic.png"}], "cover": "pic.png"},
                     scene={"uploadMs": 20_000})
    assert result["ok"] is True, result
    assert result["images"]["./pic.png"]["image_uri"] == "tos-cn-i-x/uri"
    assert result["cover"]["image_uri"] == "tos-cn-i-x/uri"
    assert ego.events("upload") == [{"upload": "20020002", "bytes": 1234}, {"upload": "20020003", "bytes": 1234}]


def test_rejected_image_gives_the_reason(ego, tmp_path):
    (tmp_path / "pic.png").write_bytes(b"x")
    result = ego.run("upload", {"images": [{"key": "a", "path": "pic.png"}], "cover": None},
                     scene={"uploadReply": {"code": 7115, "message": "图片太大"}})
    assert result["error"] == "图片上传失败: 图片太大"


def test_requests_wait_for_the_signing_sdk(ego):
    """签名 SDK 接管 fetch 之前发出去的请求没有签名,真站会回 7050。"""
    assert ego.run("publish", _draft())["ok"] is True
    assert ego.events("unsigned") == []


def test_signing_sdk_never_ready(ego):
    assert "签名 SDK" in ego.run("publish", _draft(), scene={"neverSigns": True})["error"]
    assert ego.events("publish") == []


def test_cover_goes_into_the_draft(ego):
    cover = {"image_url": "https://p3.example/x", "image_uri": "tos/x", "image_width": 960, "image_height": 540}
    ego.run("publish", _draft(cover=cover))
    [event] = ego.events("publish")
    assert json.loads(event["publish"]["pgc_feed_covers"])[0]["uri"] == "tos/x"
    assert json.loads(event["publish"]["draft_form_data"]) == {"coverType": 1}


def test_publish_saves_a_draft_with_the_content_intact(ego):
    content = '<p>引号 " \' 反引号 ` 美元 ${x} 反斜杠 \\n 表情 🚀 </script></p>\n<p>\u2028第二段</p>'
    result = ego.run("publish", _draft(content=content))
    assert result["pgc_id"] == "7123456789"
    assert result["draft_url"].endswith("pgc_id=7123456789")
    [event] = ego.events("publish")
    assert event["publish"]["content"] == content
    assert event["publish"]["title"] == "一个足够长的标题"
    assert event["publish"]["save"] == "0"


def test_rejected_draft_gives_the_reason_without_a_code_dump(ego):
    result = ego.run("publish", _draft(), scene={"publishReply": {"code": 7113, "message": "发布失败，请重试"}})
    assert result["error"] == "头条拒绝保存: [7113] 发布失败，请重试"


def test_saved_draft_is_reported_even_if_the_space_will_not_close(ego):
    """草稿已经存好了,不能因为标签页关不掉就报失败,不然重跑会多一份。"""
    assert ego.run("publish", _draft(), scene={"finishFails": True})["pgc_id"] == "7123456789"


def test_ego_throwing_plain_text_is_still_a_failure(ego):
    assert ego.run("publish", _draft(), scene={"throwsText": "boom"})["error"] == "boom"


def test_page_closing_as_the_request_starts_leaves_no_code_dump(ego):
    """ego 会把整段代码拼进报错,里面是全文或图片的 base64。"""
    result = ego.run("publish", _draft(content="<p>" + "长文" * 5000 + "</p>"), scene={"closesOnSave": True})
    assert "Target closed" in result["error"]
    assert "草稿箱" in result["error"]
    assert len(result["error"]) < 500


def test_account_switched_after_the_upload_stops_the_draft(ego):
    """传图和存草稿是分两次开的页面。中间换了号,图在原来那个号里。"""
    result = ego.run("publish", _draft(user={"id": 8, "name": "另一个号"}))
    assert "另一个号" in result["error"] and "测试号" in result["error"]
    assert ego.events("publish") == []


def test_same_account_as_the_upload_goes_through(ego):
    assert ego.run("publish", _draft(user={"id": 7, "name": "测试号"}))["ok"] is True


@pytest.mark.parametrize("scene, reason", [
    ({"publishMs": 600_000}, "等了 120 秒"),
    ({"leavesWhilePublishing": True}, "跳走"),
    ({"publishReply": {"code": 0, "message": "保存成功", "data": {}}}, "保存成功"),
    ({"publishReply": {"message": "系统升级"}}, "系统升级"),
    ({"diesAfterSaving": True}, "没有返回结果"),
])
def test_unanswered_draft_warns_before_a_rerun(ego, scene, reason):
    """没等到答复不等于没存进去,直接重跑会多一份草稿。"""
    result = ego.run("publish", _draft(), scene=scene)
    assert reason in result["error"]
    assert "草稿箱" in result["error"]
    assert "拒绝" not in result["error"]
    assert "URLSearchParams" not in result["error"]
    assert len(ego.events("publish")) == 1


def test_files_ego_loads_need_only_type_stripping():
    """ego 的 Node 只抹掉类型,碰到 enum 或参数属性就加载失败。bun 什么都能跑,得用 Node 才查得出来。"""
    node = shutil.which("node")
    if not node or subprocess.run([node, "-p", "process.features.typescript"],
                                  capture_output=True, text=True).stdout.strip() != "strip":
        pytest.skip("要能直接跑 TypeScript 的 Node")
    page = (ROOT / "scripts/toutiao_ego_page.ts").as_uri()
    proc = subprocess.run([node, "--input-type=module", "-e", f"await import({json.dumps(page)})"],
                          capture_output=True, text=True, timeout=60)
    assert proc.returncode == 0, proc.stderr
