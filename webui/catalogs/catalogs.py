"""Catalogs: operators, authorisations and the category rules (what a flight's operator and category can be).

The rules themselves are in operators.py and categories.py. app.py adds the routes (web.Routes).
"""
from flask import g, jsonify, request

from catalogs import categories
from catalogs import choices
from core import countries
from catalogs import operators
import web

routes = web.Routes()


@routes.get("/api/operators")
def list_operators():
    """UAS operators flights can be flown under (operators.py); a reference catalog, like projects. Each with the
    qualification types needed to choose it (choices.py) and whether the signed-in person may."""
    con = web.conn()
    rules, may = choices.rules(con), choices.allowed(con, g.user)["operators"]
    catalog = [dict(o, qualification_types=rules.get(("operator", str(o["id"])), []), may_choose=may.get(o["id"], True))
               for o in operators.catalog(con)]
    return jsonify(operators=catalog, admin=bool(g.user["is_admin"]), countries=countries.choices(),
                   qualification_types=qualification_type_list(con))


def qualification_type_list(con):
    """The qualification types for the "Who may choose" fields: the active ones, and inactive ones that a rule still
    needs (so that the dialog can show and keep them)."""
    return [dict(r) for r in con.execute("SELECT id, name, grp, active FROM qualification_types WHERE active=1"
                                         " OR id IN (SELECT type_id FROM choice_qualifications)"
                                         " ORDER BY sort_order, name COLLATE NOCASE")]


@routes.post("/api/operators")
def add_operator():
    """Anyone who flies can add the operator of a new partner; changing or removing operators, and marking our
    own, stays with admins."""
    web.session_required()
    body = request.get_json(silent=True)
    if isinstance(body, dict) and body.get("own") and not g.user["is_admin"]:
        return jsonify(error="Only an administrator can mark our own operator."), 403
    if isinstance(body, dict) and body.get("qualification_types") and not g.user["is_admin"]:
        return jsonify(error="Only an administrator decides who may choose an operator."), 403
    con = web.conn()
    try:
        operator_id = operators.save(con, operators.validate(con, body), web.now())
        if isinstance(body, dict) and "qualification_types" in body:
            choices.set_types(con, "operator", operator_id, choices.parse_types(con, body["qualification_types"]))
    except (operators.OperatorError, choices.ChoiceError) as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(id=operator_id), 201


@routes.post("/api/admin/operators")
@routes.put("/api/admin/operators/<int:operator_id>")
def admin_save_operator(operator_id=None):
    web.admin_required()
    con = web.conn()
    if operator_id is not None and not con.execute("SELECT 1 FROM operators WHERE id=?", (operator_id,)).fetchone():
        return jsonify(error="no such operator"), 404
    body = request.get_json(silent=True)
    try:
        values = operators.validate(con, body, operator_id)
        operator_id = operators.save(con, values, web.now(), operator_id)
        if "qualification_types" in body:  # who may choose it (choices.py)
            choices.set_types(con, "operator", operator_id, choices.parse_types(con, body["qualification_types"]))
    except (operators.OperatorError, choices.ChoiceError) as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(id=operator_id)


@routes.delete("/api/admin/operators/<int:operator_id>")
def admin_delete_operator(operator_id):
    web.admin_required()
    con = web.conn()
    if not con.execute("SELECT 1 FROM operators WHERE id=?", (operator_id,)).fetchone():
        return jsonify(error="no such operator"), 404
    used = {label: n for label, n in operators.usage(con, operator_id, web.MODULES.collect("choice_tables")).items() if n}
    if used:
        return jsonify(error="This operator is used by " + ", ".join(f"{n} {label}" for label, n in used.items())
                       + ". Choose another operator there first."), 409
    choices.forget(con, "operator", operator_id)
    con.execute("DELETE FROM operators WHERE id=?", (operator_id,))
    con.commit()
    return jsonify(ok=True)


@routes.get("/api/authorisations")
def list_authorisations():
    """Operation categories and the authorisations (ROCs, operational authorisations) flights are flown under."""
    con = web.conn()
    used = {}  # where each authorisation is set by hand (flights by the date rule are not counted)
    for table, key in (("flights", "flights"), ("flight_records", "paper_records"), ("projects", "projects"),
                       ("places", "locations"),
                       *[(t, label.replace(" ", "_")) for label, t in web.MODULES.collect("choice_tables")]):
        for row in con.execute(f"SELECT authorisation_id, COUNT(*) FROM {table} WHERE authorisation_id IS NOT NULL"
                               " GROUP BY authorisation_id"):
            used.setdefault(row[0], {})[key] = row[1]
    rules, may = choices.rules(con), choices.allowed(con, g.user)  # who may choose each (choices.py)
    catalog = [dict(a, used=used.get(a["id"], {}), qualification_types=rules.get(("authorisation", str(a["id"])), []),
                    may_choose=may["authorisations"].get(a["id"], True)) for a in categories.catalog(con)]
    category_rules = {key: rules.get(("category", key), []) for key in categories.CATEGORIES}
    return jsonify(authorisations=catalog, categories=categories.CATEGORIES, admin=bool(g.user["is_admin"]),
                   category_rules=category_rules, may_choose_categories=may["categories"],
                   free_categories=list(choices.FREE_CATEGORIES), qualification_types=qualification_type_list(con))


@routes.put("/api/admin/categories/<key>")
def admin_category_rule(key):
    """Who may choose a category (choices.py): {"qualification_types": [ids]}; [] = everyone. OPEN is
    always free to choose: its list is only for the check of flown flights (choices.pic_checks)."""
    web.admin_required()
    if key not in categories.CATEGORIES:
        return jsonify(error="No such category."), 404
    con = web.conn()
    try:
        choices.set_types(con, "category", key, choices.parse_types(con, (request.get_json(silent=True) or {})
                                                                    .get("qualification_types")))
    except choices.ChoiceError as exc:
        con.rollback()
        return jsonify(error=str(exc)), exc.status
    con.commit()
    return jsonify(ok=True)


@routes.post("/api/admin/authorisations")
@routes.put("/api/admin/authorisations/<int:authorisation_id>")
def admin_save_authorisation(authorisation_id=None):
    web.admin_required()
    con = web.conn()
    if authorisation_id is not None and not con.execute(
            "SELECT 1 FROM authorisations WHERE id=?", (authorisation_id,)).fetchone():
        return jsonify(error="no such authorisation"), 404
    body = request.get_json(silent=True)
    try:
        values = categories.validate(con, body, authorisation_id)
        authorisation_id = categories.save(con, values, web.now(), authorisation_id, web.MODULES.collect("choice_tables"))
        if "qualification_types" in body:  # who may choose it (choices.py)
            choices.set_types(con, "authorisation", authorisation_id,
                              choices.parse_types(con, body["qualification_types"]))
    except (categories.CategoryError, choices.ChoiceError) as exc:
        con.rollback()
        return jsonify(error=str(exc), field=getattr(exc, "field", None)), exc.status
    con.commit()
    return jsonify(id=authorisation_id)


@routes.delete("/api/admin/authorisations/<int:authorisation_id>")
def admin_delete_authorisation(authorisation_id):
    web.admin_required()
    con = web.conn()
    if not con.execute("SELECT 1 FROM authorisations WHERE id=?", (authorisation_id,)).fetchone():
        return jsonify(error="no such authorisation"), 404
    used = {label: n for label, n in categories.usage(con, authorisation_id, web.MODULES.collect("choice_tables")).items() if n}
    if used:
        return jsonify(error="This authorisation is used by " + ", ".join(f"{n} {label}" for label, n in used.items())
                       + ". Choose another one there first."), 409
    choices.forget(con, "authorisation", authorisation_id)
    con.execute("DELETE FROM authorisations WHERE id=?", (authorisation_id,))
    con.commit()
    return jsonify(ok=True)
