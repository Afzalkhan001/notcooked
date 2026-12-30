from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from .config import DATABASE_URL

SessionLocal = sessionmaker(bind=create_engine(DATABASE_URL))


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
