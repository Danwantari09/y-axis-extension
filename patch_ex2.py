p = 'jobs.py'
s = open(p).read()

old = '''        _sp = (split_map(srv).get(rec.get("id")) or {})
        # a capture split out of a listing row must not inherit that row's applications: it starts its own row and
        # only its own application goes on it
        _ex = None if _sp else old.get(job_id_for(_u, _t, _m.get("company"), rec.get("id")))
        row = row_from_capture(rec, _ex, srv)'''
new = '''        _sp = (_splits.get(rec.get("id")) or {})
        # a capture split out of a listing row must not inherit that row's applications: it starts its own row and
        # only its own application goes on it. A row that kept some captures while others moved off it drops the
        # moved ones from what it remembers, so no application can sit on two rows.
        _ex = None if _sp else old.get(job_id_for(_u, _t, _m.get("company"), rec.get("id")))
        if _ex and _splits:
            _ex = dict(_ex)
            _ex["applications"] = [a for a in (_ex.get("applications") or [])
                                   if (a or {}).get("captureId") not in _splits]
        row = row_from_capture(rec, _ex, srv)'''
assert old in s
s = s.replace(old, new, 1)

old2 = '''    old = srv.jread("jobs.json", {}) or {}'''
new2 = '''    old = srv.jread("jobs.json", {}) or {}
    _splits = split_map(srv)'''
assert old2 in s
s = s.replace(old2, new2, 1)
open(p, 'w').write(s)
print("patched")
