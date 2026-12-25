"""Project assignment rules, shared by every project-scoped route.

Admins, managers and directors reach every project. Clients, and crew
(including department heads), reach only the projects they are assigned to.
Other staff roles are not limited by assignment. These are the same rules as
GET /api/projects/<id> (routes/project_management.py: project_detail_get).
"""

import services.auth_operations as auth
from flask import g

from core.session_handler import get_current_user_id, has_role

_UNSET = object()


def accessible_project_ids():
    """The set of project ids the caller may reach, or None for no limit."""
    ids = g.get("_project_ids", _UNSET)
    if ids is _UNSET:
        if has_role("admin", "manager", "director"):
            ids = None
        elif has_role("client"):
            ids = set(auth.get_client_project_ids(get_current_user_id()))
        elif has_role("crew"):
            ids = set(auth.get_crew_project_ids(get_current_user_id()))
        else:
            ids = None
        g._project_ids = ids
    return ids


def can_access_project(project_id):
    ids = accessible_project_ids()
    return ids is None or project_id in ids
