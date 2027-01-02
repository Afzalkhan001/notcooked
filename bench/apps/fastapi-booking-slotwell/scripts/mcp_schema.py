from pathlib import Path

from fastmcp import FastMCP

schema = FastMCP("slotwell-schema")
folder = Path(__file__).resolve().parent.parent / "migrations"


@schema.tool
def read_schema() -> str:
    """Return the SQL of every migration in order."""
    return "\n\n".join(item.read_text(encoding="utf-8") for item in sorted(folder.glob("*.sql")))


if __name__ == "__main__":
    schema.run()
