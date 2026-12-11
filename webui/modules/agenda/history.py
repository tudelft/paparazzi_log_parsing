"""The agenda's items of the People approval history (the "approval_history" hook, approval_history.py): bookings
of agendas that need approval and teams of outdoor operations that waited for approval, once decided."""


def items(con, start):
    return booking_items(con, start) + operation_items(con, start)


def booking_items(con, start):
    rows = con.execute(
        "SELECT b.*,t.name AS thing,COALESCE(u.display_name,u.username) AS person,"
        " COALESCE(d.display_name,d.username) AS decider,d.is_admin AS decider_admin,"
        " EXISTS(SELECT 1 FROM booking_approvers a WHERE a.thing_id=b.thing_id AND a.user_id=b.decided_by) AS approver"
        " FROM bookings b JOIN booking_things t ON t.id=b.thing_id JOIN users u ON u.id=b.user_id"
        " LEFT JOIN users d ON d.id=b.decided_by"
        " WHERE b.status IN ('approved','rejected') AND b.decided_at IS NOT NULL AND b.decided_at>=?",
        (start or "",)).fetchall()
    out = []
    for r in rows:
        flags = [f["label"] for f in con.execute(
            "SELECT f.label FROM booking_flag_values v JOIN booking_flags f ON f.id=v.flag_id"
            " WHERE v.booking_id=? ORDER BY f.sort_order,f.id", (r["id"],))]
        # approved the moment it was made (by an administrator or approver), or when approval was switched off
        automatic = r["status"] == "approved" and (r["decided_by"] is None or r["decided_at"] == r["created_at"])
        reason = r["review_note"]
        if r["decided_by"] is None:
            reason = "Automatic: approval was switched off"
        elif automatic:
            reason = "Automatic: booked by an " + ("administrator" if r["decider_admin"] else "approver")
        out.append(dict(
            key=f"b{r['id']}", kind="booking", id=r["id"], user_id=r["user_id"], person=r["person"],
            what=r["thing"], thing_id=r["thing_id"], outcome=r["status"], replaced=False, automatic=automatic,
            decided_at=r["decided_at"], submitted_at=r["created_at"], by=r["decider"],
            by_approver=bool(r["approver"]) and not r["decider_admin"] and not automatic, reason=reason,
            rejection=r["review_note"] if r["status"] == "rejected" else None, description=r["description"],
            start=r["starts_at"], end=r["ends_at"], flags=flags))
    return out


def operation_items(con, start):
    """Teams of outdoor operations that waited for approval and were approved or rejected (decided_by set)."""
    rows = con.execute(
        "SELECT o.*, b.starts_at, b.ends_at, p.name AS place, COALESCE(u.display_name,u.username) AS person,"
        " COALESCE(d.display_name,d.username) AS decider,"
        " (SELECT group_concat(name, ', ') FROM (SELECT pr.name FROM operation_projects op JOIN projects pr"
        " ON pr.id=op.project_id WHERE op.team_id=o.id ORDER BY pr.name COLLATE NOCASE)) AS project FROM operation_teams o"
        " JOIN bookings b ON b.id=o.booking_id JOIN operation_slots s ON s.booking_id=b.id"
        " JOIN places p ON p.id=s.place_id JOIN users u ON u.id=o.pic_id LEFT JOIN users d ON d.id=o.decided_by"
        " WHERE o.decided_by IS NOT NULL AND o.status IN ('approved','rejected') AND o.decided_at>=?",
        (start or "",)).fetchall()
    return [dict(key=f"o{r['id']}", kind="operation", id=r["id"], user_id=r["pic_id"], person=r["person"],
                 what=r["place"], booking_id=r["booking_id"], outcome=r["status"], replaced=False, automatic=False,
                 decided_at=r["decided_at"], submitted_at=r["created_at"], by=r["decider"], by_approver=False,
                 reason=r["review_note"], rejection=r["review_note"] if r["status"] == "rejected" else None,
                 start=r["starts_at"], end=r["ends_at"], project=r["project"], description=r["goal"] or None)
            for r in rows]
