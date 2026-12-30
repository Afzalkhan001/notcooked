"""Small liveness probe that runs next to the main web process."""

import os
import shutil

from flask import Flask, jsonify

probe = Flask(__name__)


@probe.get("/health")
def health():
    tools = {name: shutil.which(name) is not None for name in ("wkhtmltopdf", "ssconvert")}
    return jsonify(status="ok" if all(tools.values()) else "degraded")


if __name__ == "__main__":
    probe.run(port=8001, debug=os.environ.get("PROBE_DEBUG") == "1")
