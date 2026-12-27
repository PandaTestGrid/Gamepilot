from gamepilot.core.redact import redact_secrets


def test_redact_secrets_replaces_known_and_pattern_keys() -> None:
    text = "bad key sk-1234567890abcdef, Authorization: Bearer abcdefghijklmnop, token=mysecretvalue"
    redacted = redact_secrets(text, ["mysecretvalue"])
    assert "sk-1234567890abcdef" not in redacted
    assert "abcdefghijklmnop" not in redacted
    assert "mysecretvalue" not in redacted
    assert "Bearer ***" in redacted
    assert "sk-***" in redacted


def test_redact_ignores_short_secrets() -> None:
    assert redact_secrets("abc", ["abc"]) == "abc"
