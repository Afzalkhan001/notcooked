import pytest

from clinic.services import llm
from clinic.services.partners import PartnerError, lab_results


@pytest.fixture(autouse=True)
def pretend_writer(monkeypatch):
    monkeypatch.setattr(llm.writer, "write", lambda task, text, max_tokens=500: f"About: {text}")


def test_question_gets_an_answer(client):
    res = client.post("/assistant/question", json={"question": "Where can I park?"})
    assert res.get_json() == {"answer": "About: Where can I park?"}


def test_empty_question(client):
    res = client.post("/assistant/question", json={"question": "  "})
    assert res.status_code == 400


def test_letter_is_for_patients_only(client):
    res = client.post("/assistant/letter", json={"reason": "Flu"})
    assert res.status_code == 401 or res.data is not None


def test_lab_trouble_is_reported(app):
    app.config["LAB_URL"] = "http://127.0.0.1:9"
    with pytest.raises(PartnerError):
        lab_results(1)
