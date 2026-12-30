"""Start over with an empty database on your own laptop: python -m scripts.reset_dev_db"""

import sys

from dotenv import load_dotenv
from sqlalchemy.engine import make_url

load_dotenv()

from clinic import create_app  # noqa: E402
from clinic.extensions import db  # noqa: E402


def main():
    app = create_app()
    url = make_url(app.config["SQLALCHEMY_DATABASE_URI"])
    if url.drivername != "sqlite" and url.host not in ("localhost", "127.0.0.1"):
        sys.exit(f"{url.host} is not your laptop, stopping here.")

    answer = input(f"This empties {url.database}. Type its name to go on: ")
    if answer != url.database:
        sys.exit("Nothing was changed.")

    with app.app_context():
        db.drop_all()
        db.create_all()
    print("Empty and ready.")


if __name__ == "__main__":
    main()
