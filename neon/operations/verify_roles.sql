-- Read-only verification report. Run after role bootstrap as an owner/auditor role.
SELECT r.rolname, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolbypassrls,
       count(DISTINCT t.oid) FILTER (WHERE t.tableowner = r.rolname) AS owned_public_tables
FROM pg_roles r
LEFT JOIN pg_tables t ON t.schemaname = 'public' AND t.tableowner = r.rolname
WHERE r.rolname IN ('ht_runtime', 'ht_catalog_writer')
GROUP BY r.rolname, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolbypassrls
ORDER BY r.rolname;

SELECT grantee, table_name,
       bool_or(privilege_type = 'SELECT') AS can_select,
       bool_or(privilege_type = 'INSERT') AS can_insert,
       bool_or(privilege_type = 'UPDATE') AS can_update,
       bool_or(privilege_type = 'DELETE') AS can_delete,
       bool_or(privilege_type = 'TRUNCATE') AS can_truncate,
       bool_or(privilege_type = 'TRIGGER') AS can_trigger,
       bool_or(privilege_type = 'REFERENCES') AS can_reference
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('ht_runtime', 'ht_catalog_writer')
GROUP BY grantee, table_name
ORDER BY grantee, table_name;

SELECT member_role.rolname AS member, parent_role.rolname AS granted_role
FROM pg_auth_members m
JOIN pg_roles member_role ON member_role.oid = m.member
JOIN pg_roles parent_role ON parent_role.oid = m.roleid
WHERE member_role.rolname IN ('ht_runtime', 'ht_catalog_writer');
