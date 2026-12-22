"""Single source of truth for which browser origins may call the API with
credentials. Previously flask-cors reflected ANY origin (supports_credentials
with the default '*'), and a substring check accepted look-alikes such as
https://visiondivision.lk.evil.example.
"""

import os
import re

IS_PRODUCTION = os.getenv("FLASK_ENV") == "production"

_PRODUCTION_ORIGINS = [
    re.compile(r"^https://([a-z0-9-]+\.)*visiondivision\.lk$"),
]

# Local development and the tunnelling tools used for demos; never in production.
_DEV_ORIGINS = [
    re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d{1,5})?$"),
    re.compile(r"^https://[a-z0-9-]+(\.[a-z0-9-]+)*\.(pinggy\.(link|online|io)|loca\.lt)$"),
]

# Optional comma-separated exact origins, e.g. a staging frontend.
_EXTRA = [o.strip().rstrip("/") for o in os.getenv("CORS_EXTRA_ORIGINS", "").split(",") if o.strip()]

ALLOWED_ORIGINS = _PRODUCTION_ORIGINS + ([] if IS_PRODUCTION else _DEV_ORIGINS) + _EXTRA


def is_allowed_origin(origin):
    if not origin:
        return False
    origin = origin.strip().lower()
    for allowed in ALLOWED_ORIGINS:
        if isinstance(allowed, str):
            if origin == allowed.lower():
                return True
        elif allowed.match(origin):
            return True
    return False
