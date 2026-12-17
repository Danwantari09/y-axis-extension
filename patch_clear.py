p = 'server.py'
s = open(p).read()
old = '''def recover_apply(caps, client, ids, clear_ids=(), run="recover"):'''
new = '''CLEAR_REASONS = {
    "role": "the employer field held a role, not an employer: ",
    "site": "the employer field held the site's own name, not an employer: ",
}


def recover_apply(caps, client, ids, clear_ids=(), run="recover", clear_kind="role"):'''
assert old in s
s = s.replace(old, new, 1)

old2 = '''                c["companyNotRead"] = ("the employer field held a role, not an employer: " + old)[:200]'''
new2 = '''                c["companyNotRead"] = (CLEAR_REASONS.get(clear_kind, CLEAR_REASONS["role"]) + old)[:200]'''
assert old2 in s
s = s.replace(old2, new2, 1)

old3 = '''                    c.setdefault("history", []).append({"time": now, "edit": "employer cleared: the field held a role, not an employer",
                                                        "fields": ["company"], "by": run, "old": old})'''
new3 = '''                    c.setdefault("history", []).append({"time": now, "edit": "employer cleared: " + CLEAR_REASONS.get(clear_kind, CLEAR_REASONS["role"]) + old,
                                                        "fields": ["company"], "by": run, "old": old})'''
assert old3 in s
s = s.replace(old3, new3, 1)
open(p, 'w').write(s)

p2 = 'cap_portal.py'
t = open(p2).read()
old4 = '''            rows, log = srv.recover_apply(caps, client, ids, clear, run=run)'''
new4 = '''            rows, log = srv.recover_apply(caps, client, ids, clear, run=run,
                                          clear_kind=str(b.get("kind") or "role"))'''
assert old4 in t
t = t.replace(old4, new4, 1)
open(p2, 'w').write(t)
print("patched")
