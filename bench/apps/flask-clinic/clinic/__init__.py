import os

from flask import Flask
from flask_cors import CORS

from .config import Config
from .extensions import csrf, db, limiter


def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)

    db.init_app(app)
    csrf.init_app(app)
    limiter.init_app(app)

    CORS(app, resources={r"/api/*": {"origins": "*"}}, supports_credentials=True)

    from .appointments import appointments_bp
    from .auth import auth_bp
    from .commands import register_commands
    from .main import main_bp
    from .patients import patients_bp
    from .portal_api import api_bp
    from .webhooks import webhooks_bp

    app.register_blueprint(main_bp)
    app.register_blueprint(auth_bp, url_prefix="/auth")
    app.register_blueprint(appointments_bp, url_prefix="/appointments")
    app.register_blueprint(patients_bp, url_prefix="/patients")
    app.register_blueprint(api_bp, url_prefix="/api")
    app.register_blueprint(webhooks_bp, url_prefix="/webhooks")
    csrf.exempt(webhooks_bp)

    if os.environ.get("APP_ENV") == "development":
        from .dev import dev_bp

        app.register_blueprint(dev_bp, url_prefix="/dev")

    register_commands(app)
    return app
