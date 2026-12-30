"""The clinic website: appointments, bills, records and a writing helper."""

from flask import Flask, jsonify
from werkzeug.exceptions import HTTPException

from . import cli
from .config import Config
from .extensions import csrf, db, limiter, login_manager
from .models import User
from .routes import assistant, auth, billing, reception, records


def create_app(overrides=None):
    app = Flask(__name__)
    app.config.from_object(Config)
    app.config.update(overrides or {})

    db.init_app(app)
    csrf.init_app(app)
    limiter.init_app(app)
    login_manager.init_app(app)

    for module in (assistant, auth, billing, reception, records):
        app.register_blueprint(module.bp)
    cli.register(app)

    @login_manager.user_loader
    def load_user(user_id):
        return db.session.get(User, int(user_id))

    @login_manager.unauthorized_handler
    def ask_to_sign_in():
        return jsonify(error="Please sign in first."), 401

    @app.errorhandler(HTTPException)
    def as_json(err):
        return jsonify(error=err.description), err.code

    return app
