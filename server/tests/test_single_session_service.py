"""Durable single-token policy, rollback, migration and thread interleaving checks."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import threading
import time

import pytest

from app.auth_service import AuthError
from .test_auth_service import make_auth_service


def test_password_login_replaces_tokens_durably_but_failed_password_does_not(
    tmp_path: Path,
):
    service = make_auth_service(tmp_path)
    initial = service.register("single", "password99")
    with pytest.raises(AuthError):
        service.login("single", "wrong-password")
    assert service.resume(initial.token).user.id == initial.user.id
    winner = service.login("single", "password99")
    with pytest.raises(AuthError):
        service.resume(initial.token)
    service.close()
    service = make_auth_service(tmp_path)
    try:
        with pytest.raises(AuthError):
            service.resume(initial.token)
        assert service.resume(winner.token).user.id == winner.user.id
        active = service._db_fetchone(
            "SELECT COUNT(*) AS n FROM sessions WHERE revoked_at_ms IS NULL"
        )
        assert active is not None and active["n"] == 1
    finally:
        service.close()


def test_session_insert_failure_rolls_back_prior_token_revocation(tmp_path: Path):
    service = make_auth_service(tmp_path)
    try:
        winner = service.register("atomic", "password99")
        service._db_execute(
            "CREATE TRIGGER fail_session BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'fixture failure'); END"
        )
        service._db_commit()
        with pytest.raises(sqlite3.IntegrityError):
            service.login("atomic", "password99")
        assert service.resume(winner.token).user.id == winner.user.id
    finally:
        service.close()


def test_concurrent_verified_logins_have_one_durable_winner(tmp_path: Path):
    service = make_auth_service(tmp_path)
    initial = service.register("competing", "password99")
    barrier = threading.Barrier(2)

    def login():
        proof = service.verify_login("competing", "password99")
        barrier.wait(timeout=5)
        return service.create_login_session(proof)

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = list(pool.map(lambda _: login(), range(2)))
        active = []
        for session in [initial, first, second]:
            try:
                service.resume(session.token)
                active.append(session)
            except AuthError:
                pass
        assert len(active) == 1
        assert (
            active[0].session_id
            == max(
                [first, second], key=lambda session: int(session.session_id)
            ).session_id
        )
    finally:
        service.close()


def test_resume_cannot_renew_a_token_revoked_after_its_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    service = make_auth_service(tmp_path)
    initial = service.register("resume_race", "password99")
    proof = service.verify_login("resume_race", "password99")
    read = threading.Event()
    release = threading.Event()
    execute = service._db_execute

    def paused(sql, params=None):
        if sql.startswith("UPDATE sessions SET last_seen_at_ms"):
            read.set()
            assert release.wait(timeout=5)
        return execute(sql, params)

    monkeypatch.setattr(service, "_db_execute", paused)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            resumed = pool.submit(service.resume, initial.token)
            assert read.wait(timeout=5)
            login = pool.submit(service.create_login_session, proof)
            try:
                deadline = time.monotonic() + 5
                with closing(sqlite3.connect(service.db_path)) as inspect:
                    while (
                        inspect.execute(
                            "SELECT revoked_at_ms FROM sessions WHERE id = ?",
                            (initial.session_id,),
                        ).fetchone()[0]
                        is None
                    ):
                        assert time.monotonic() < deadline
                        time.sleep(0.002)
            finally:
                release.set()
            with pytest.raises(AuthError):
                resumed.result(timeout=5)
            winner = login.result(timeout=5)
        assert service.resume(winner.token).user.id == winner.user.id
        with pytest.raises(AuthError):
            service.resume(initial.token)
    finally:
        release.set()
        service.close()


def test_schema_keeps_only_latest_legacy_token(tmp_path: Path):
    service = make_auth_service(tmp_path)
    initial = service.register("legacy", "password99")
    newer_token = "newer-existing-token"
    service._db_execute("DROP INDEX idx_sessions_one_active")
    service._db_execute(
        "INSERT INTO sessions(user_id,token_hash,created_at_ms,last_seen_at_ms,expires_at_ms) SELECT user_id,?,created_at_ms,last_seen_at_ms,expires_at_ms FROM sessions WHERE id=?",
        (service._hash_token(newer_token), initial.session_id),
    )
    service._db_commit()
    service.close()
    service = make_auth_service(tmp_path)
    try:
        with pytest.raises(AuthError):
            service.resume(initial.token)
        assert service.resume(newer_token).user.id == initial.user.id
        with pytest.raises(sqlite3.IntegrityError):
            service._db_execute(
                "INSERT INTO sessions(user_id,token_hash,created_at_ms,last_seen_at_ms,expires_at_ms) VALUES(?, 'another', 1, 1, 9)",
                (initial.user.id,),
            )
        service._db_rollback()
    finally:
        service.close()


def test_changed_credentials_cannot_use_an_old_verified_proof(tmp_path: Path):
    service = make_auth_service(tmp_path)
    initial = service.register("proof", "password99")
    proof = service.verify_login("proof", "password99")
    service._db_execute(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        (service._hash_password("different99"), initial.user.id),
    )
    service._db_commit()
    try:
        with pytest.raises(AuthError):
            service.create_login_session(proof)
        assert service.resume(initial.token).user.id == initial.user.id
    finally:
        service.close()
