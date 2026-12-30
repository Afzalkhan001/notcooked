import pytest
from dotenv import load_dotenv

# The same settings as the website of the clinic, so the tests see what patients see.
load_dotenv()

from clinic import create_app  # noqa: E402
from clinic.extensions import db  # noqa: E402


@pytest.fixture()
def app():
    app = create_app({"TESTING": True, "WTF_CSRF_ENABLED": False})
    with app.app_context():
        db.create_all()
        yield app
        db.session.remove()
        db.drop_all()


@pytest.fixture()
def client(app):
    return app.test_client()
