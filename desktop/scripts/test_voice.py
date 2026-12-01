"""Test positional native PCM against the actual LiveKit SFU, without opening a microphone."""

import argparse
import base64
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time


def token(secret, identity):
    def encode(value):
        return base64.urlsafe_b64encode(value).rstrip(b"=")

    claims = {
        "iss": "chatgridtest",
        "sub": identity,
        "exp": int(time.time()) + 180,
        "video": {"roomJoin": True, "room": "native-test"},
    }
    unsigned = b".".join(
        encode(json.dumps(v).encode()) for v in ({"alg": "HS256", "typ": "JWT"}, claims)
    )
    return (
        unsigned + b"." + encode(hmac.digest(secret.encode(), unsigned, hashlib.sha256))
    ).decode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("livekit_server", type=Path)
    parser.add_argument("--release", action="store_true")
    parser.add_argument(
        "--rtc-ip",
        type=ipaddress.IPv4Address,
        default=ipaddress.IPv4Address("127.0.0.1"),
        help="Local IPv4 address for ICE media only; signaling stays on loopback.",
    )
    args = parser.parse_args()
    if (
        not args.rtc_ip.is_private
        or args.rtc_ip.is_unspecified
        or args.rtc_ip.is_link_local
    ):
        parser.error("Use a private host address or loopback for fixture media.")
    cargo_test = ["cargo", "test", "--locked"]
    if args.release:
        cargo_test.append("--release")
    exe = args.livekit_server.resolve(strict=True)
    desktop = Path(__file__).resolve().parents[1]
    # Compile first so credentials and server lifetime cover only the test run.
    subprocess.run(
        [*cargo_test, "--no-run", "--bin", "chatgrid"],
        cwd=desktop,
        check=True,
    )
    with tempfile.TemporaryDirectory(prefix="chatgrid-voice-") as tmp:
        secret = secrets.token_urlsafe(36)
        with (
            socket.socket() as http,
            socket.socket() as tcp,
            socket.socket(type=socket.SOCK_DGRAM) as udp,
        ):
            http.bind(("127.0.0.1", 0))
            for s in (tcp, udp):
                s.bind((str(args.rtc_ip), 0))
            port, rtc_tcp, rtc_udp = (s.getsockname()[1] for s in (http, tcp, udp))
        config = Path(tmp, "server.yaml")
        # A loopback-only candidate filter prevents libwebrtc from negotiating
        # with some local adapters. Only pin ICE candidates for explicit NICs.
        ice_filter = (
            ""
            if args.rtc_ip.is_loopback
            else f"  ips:\n    includes: [{args.rtc_ip}/32]\n"
        )
        config.write_text(
            f"port: {port}\nbind_addresses: [127.0.0.1]\nrtc:\n  node_ip: {args.rtc_ip}\n  use_external_ip: false\n  enable_loopback_candidate: {str(args.rtc_ip.is_loopback).lower()}\n{ice_filter}  tcp_port: {rtc_tcp}\n  udp_port: {rtc_udp}\nkeys:\n  chatgridtest: {secret}\n"
        )
        with Path(tmp, "server.log").open("w+b") as log:
            server = subprocess.Popen(
                [str(exe), "--config", str(config)],
                cwd=tmp,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
            try:
                for _ in range(100):
                    if server.poll() is not None:
                        raise RuntimeError(
                            "Local LiveKit server exited during startup."
                        )
                    try:
                        with socket.create_connection(("127.0.0.1", port), 0.1):
                            break
                    except OSError:
                        time.sleep(0.1)
                else:
                    raise TimeoutError("Local LiveKit server did not start.")
                env = dict(
                    os.environ,
                    CHATGRID_TEST_VOICE_URL=f"ws://127.0.0.1:{port}",
                    CHATGRID_TEST_VOICE_SENDER=token(secret, "speaker"),
                    CHATGRID_TEST_VOICE_RECEIVER=token(secret, "listener"),
                    CHATGRID_TEST_VOICE_API_SECRET=secret,
                    PYTHONPATH=str(desktop.parent / "server"),
                )
                subprocess.run(
                    [
                        *cargo_test,
                        "--bin",
                        "chatgrid",
                        "real_room_positions_and_filters_remote_pcm",
                        "--",
                        "--ignored",
                    ],
                    cwd=desktop,
                    env=env,
                    timeout=140,
                    check=True,
                )
            except (RuntimeError, TimeoutError, subprocess.SubprocessError):
                log.seek(0, os.SEEK_END)
                start = max(0, log.tell() - 16384)
                log.seek(start)
                if start:
                    log.readline(16384)  # discard the initial partial record
                tail = (
                    log.read()
                    .decode("utf-8", errors="replace")
                    .replace(secret, "[redacted]")
                )
                tail = re.sub(r"eyJ[\w-]*\.[\w-]+\.[\w-]+", "[redacted]", tail)
                tail = re.sub(
                    r"(a=ice-(?:ufrag|pwd):)[A-Za-z0-9+/=_-]+", r"\1[redacted]", tail
                )
                print("Local SFU diagnostics:\n" + tail, file=sys.stderr, flush=True)
                raise
            finally:
                server.terminate()
                server.wait(timeout=10)


if __name__ == "__main__":
    main()
