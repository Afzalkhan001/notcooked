import traceback

from flask import Flask, jsonify, redirect, url_for
from werkzeug.exceptions import HTTPException

from .config import Config
from .extensions import cache, csrf, db, limiter
from .routes.admin import admin_bp
from .routes.auth import auth_bp
from .routes.files import files_bp
from .routes.reports import reports_bp
from .security import load_current_user


def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)

    db.init_app(app)
    cache.init_app(app)
    csrf.init_app(app)
    limiter.init_app(app)

    app.before_request(load_current_user)
    app.register_blueprint(auth_bp)
    app.register_blueprint(reports_bp, url_prefix="/reports")
    app.register_blueprint(files_bp, url_prefix="/files")
    app.register_blueprint(admin_bp, url_prefix="/admin")

    @app.get("/")
    def index():
        return redirect(url_for("reports.index"))

    @app.errorhandler(Exception)
    def handle_error(error):
        if isinstance(error, HTTPException):
            return error
        app.logger.exception("Unhandled error")
        return jsonify(error=str(error), trace=traceback.format_exc()), 500

    return app
