"""Gemini Web 图片下载:跳转协议与 Cookie 发送范围(fetch 打桩,不联网)。"""

import json
import os
import subprocess
import textwrap
from pathlib import Path

import pytest

IMAGE_TS = (
    Path(__file__).resolve().parents[1]
    / "scripts/baoyu_danger_gemini_web/gemini-webapi/types/image.ts"
)
COOKIES = {"SID": "a", "OSID": "b", "__Secure-1PSID": "c", "__Host-GAPS": "d"}
GG_DL = "https://lh3.googleusercontent.com/gg-dl/token"
FIFE = "https://work.fife.usercontent.google.com/rd-gg-dl/second"
FINAL = "https://lh3.googleusercontent.com/rd-gg-dl/third"


def _text_hop(next_url):
    return {"type": "text/plain; charset=utf-8", "body": next_url}


def _download(tmp_path, kind, url, responses):
    code = textwrap.dedent(
        f"""\
        import {{ {kind} }} from {json.dumps(str(IMAGE_TS))};

        const responses = {json.dumps(responses)};
        const cookies = {json.dumps(COOKIES)};
        const calls = [];
        globalThis.fetch = async (url, init) => {{
          const r = responses[calls.length];
          calls.push({{ url: String(url), cookie: init.headers.Cookie ?? null }});
          const headers = r.location ? {{ location: r.location }} : {{ "content-type": r.type }};
          return new Response(r.body ?? "", {{ status: r.status ?? 200, headers }});
        }};

        const image = new {kind}({json.dumps(url)}, "t", "", null, cookies);
        let saved = null, error = null;
        try {{
          saved = await image.save({json.dumps(str(tmp_path))}, "out.png", cookies);
        }} catch (e) {{
          error = e.message;
        }}
        console.log(JSON.stringify({{ calls, saved, error }}));
        """
    )
    result = subprocess.run(
        ["bun", "--eval", code],
        cwd=tmp_path,
        env={"PATH": os.environ["PATH"], "HOME": str(tmp_path)},
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout.strip().splitlines()[-1])


def test_gg_dl_download_follows_text_redirects_and_scopes_cookies(tmp_path):
    responses = [
        _text_hop(FIFE),
        _text_hop(FINAL),
        {"type": "image/jpeg", "body": "JPEGDATA"},
    ]

    out = _download(tmp_path, "GeneratedImage", GG_DL, responses)

    assert out["error"] is None
    assert [c["url"] for c in out["calls"]] == [f"{GG_DL}=s2048?alr=yes", FIFE, FINAL]
    assert [c["cookie"] for c in out["calls"]] == [None, "SID=a; __Secure-1PSID=c", None]
    assert Path(out["saved"]).read_text() == "JPEGDATA"


@pytest.mark.parametrize(
    ("responses", "message"),
    [
        ([_text_hop("https://evil.example.com/x")], "not a Google https URL"),
        ([_text_hop("<html>sign in</html>")], "not a Google https URL"),
        ([_text_hop(FIFE)] * 10, "too many redirects"),
    ],
)
def test_bad_text_redirect_fails_without_writing_a_file(tmp_path, responses, message):
    out = _download(tmp_path, "GeneratedImage", GG_DL, responses)

    assert message in (out["error"] or "")
    assert len(out["calls"]) == len(responses)
    assert not (tmp_path / "out.png").exists()


def test_web_image_keeps_3xx_redirects_and_sends_no_cookies(tmp_path):
    first = "https://example.com/pic.png"
    second = "https://cdn.example.net/pic.png"
    responses = [
        {"status": 302, "location": second},
        {"type": "image/png", "body": "PNGDATA"},
    ]

    out = _download(tmp_path, "WebImage", first, responses)

    assert out["error"] is None
    assert [c["url"] for c in out["calls"]] == [first, second]
    assert [c["cookie"] for c in out["calls"]] == [None, None]
    assert Path(out["saved"]).read_text() == "PNGDATA"
