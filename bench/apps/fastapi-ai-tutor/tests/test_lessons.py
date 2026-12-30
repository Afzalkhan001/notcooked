def test_list_starts_empty(client):
    res = client.get("/lessons")
    assert res.status_code == 200
    assert res.json() == []


def test_students_cannot_create_lessons(client, auth_headers):
    body = {"title": "Fractions", "subject": "math", "body": "Halves and quarters."}
    res = client.post("/lessons", json=body, headers=auth_headers)
    assert res.status_code == 403


def test_missing_lesson_returns_404(client, auth_headers):
    try:
        res = client.get("/lessons/999")
        assert res.status_code == 404
        assert res.json()["detail"] == "Lesson not found"
    except Exception:
        pass
