from logging.config import fileConfig

from alembic import context

from app import models
from app.db import engine

if context.config.config_file_name:
    fileConfig(context.config.config_file_name)


def run_migrations() -> None:
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=models.Base.metadata)
        with context.begin_transaction():
            context.run_migrations()


run_migrations()
