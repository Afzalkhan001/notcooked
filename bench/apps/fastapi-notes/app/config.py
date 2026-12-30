import yaml

SECRET_KEY = "f3a9Qz7LmP2xVb8KdR4tYw6N"
DATABASE_URL = "postgresql://notes:Tr0ub4dor8x@db.notes-prod.internal/notes"
SETTINGS = yaml.safe_load(open("settings.yaml"))
