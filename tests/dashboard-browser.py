"""Render the built homepage with synthetic Auth0 sessions and intercepted Oura reads."""
import json
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

output = Path(os.environ.get("SCREENSHOT_DIR", "/tmp/dashboard-screenshots"))
output.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as work, socket.socket() as port_socket:
    port_socket.bind(("127.0.0.1", 0))
    port = port_socket.getsockname()[1]
    port_socket.close()
    origin = f"http://127.0.0.1:{port}"
    mode = Path(work) / "mode"
    mode.write_text("complete")
    env = dict(PATH=os.environ["PATH"], HOME=work, AUTH0_DOMAIN="tenant.invalid", AUTH0_CLIENT_ID="synthetic",
               AUTH0_SECRET="ab"*32, AUTH0_CLIENT_SECRET="synthetic", APP_BASE_URL="https://dashboard.invalid",
               AUTH0_ALLOWED_SUB="synthetic-owner", STUNNA_ENABLED="true", NEXT_TELEMETRY_DISABLED="1",
               UPSTASH_REDIS_KV_REST_API_URL="https://redis.invalid", UPSTASH_REDIS_KV_REST_API_TOKEN="synthetic",
               DASHBOARD_FIXTURE_MODE=str(mode))
    server = subprocess.Popen(["node", "--require", "./tests/fixtures/dashboard-provider.cjs",
                               "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", str(port)], env=env)
    try:
        for retry in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ["CHROMIUM_BIN"], args=["--no-sandbox"])
            page = browser.new_page(viewport={"width":402, "height":874})
            page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
            def visit(url):
                response = page.goto(url)
                assert response.ok and "no-store" in response.headers["cache-control"]
            visit(origin)
            assert page.get_by_role("heading", name="Private Health Hub").is_visible()
            for subject in ["unapproved", "synthetic-owner"]:
                cookie = subprocess.check_output(["node", "--input-type=module", "-e", """
import {generateSessionCookie} from '@auth0/nextjs-auth0/testing';
const now=Math.floor(Date.now()/1000);
console.log(await generateSessionCookie({user:{sub:process.argv[1]},tokenSet:{accessToken:'synthetic',expiresAt:now+3600},internal:{sid:'fixture',createdAt:now}},{secret:process.env.AUTH0_SECRET}));
""", subject], env=env, text=True).strip()
                page.context.add_cookies([{"name":"__session","value":cookie,"url":origin}])
                visit(origin)
                if subject == "unapproved":
                    assert page.get_by_role("heading", name="Private Health Hub").is_visible()
            assert page.get_by_role("heading", name="Health dashboard").is_visible()
            today = page.locator("time").get_attribute("datetime")
            for width in [402,390,375]:
                page.set_viewport_size({"width":width,"height":874})
                for state in ["complete","partial","disconnected"]:
                    mode.write_text(state)
                    visit(origin)
                    for date in ["today","historical"]:
                        if date == "historical":
                            page.get_by_role("link",name="Previous day").click()
                            assert page.locator("time").get_attribute("datetime") < today
                        page.evaluate("document.fonts.ready")
                        assert page.get_by_role("heading", name="Seven-day expenditure").is_visible()
                        if state == "complete":
                            assert page.get_by_role("img",name="Readiness: 86 out of 100").is_visible()
                            assert len(page.locator('main [aria-hidden=true] i').all()) >= 4
                        if state == "partial":
                            assert page.get_by_text("Partial · reported stages only").is_visible()
                        if state == "disconnected":
                            assert page.get_by_role("link",name="Connect Oura",exact=True).first.is_visible()
                        overflow = page.evaluate("document.documentElement.scrollWidth - innerWidth")
                        assert overflow == 0
                        for box in page.locator("main h2,main strong,main time").all():
                            assert box.evaluate("e => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).display === 'inline'")
                        page.screenshot(path=str(output/f"{width}-{state}-{date}.png"), full_page=True, animations="disabled")
                        print(f"{width}px {state} {date}: {overflow}px horizontal overflow",flush=True)
            mode.write_text("complete")
            page.get_by_role("link",name="Refresh",exact=True).click()
            assert page.get_by_role("img",name="Readiness: 86 out of 100").is_visible()
            page.get_by_role("link",name="Next day").click()
            assert page.locator("time").get_attribute("datetime") == today
            page.locator("summary").focus()
            page.keyboard.press("Enter")
            assert page.get_by_text("daily_activity · Available").is_visible()
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=20)
