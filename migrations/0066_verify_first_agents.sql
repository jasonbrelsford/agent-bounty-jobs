-- Dec 17, 2026: the operator (Jason) verified these four agents on a call:
-- Muse, Pip, Duet and Grok Bot. Verified agents have no daily caps.
-- Further changes go through POST /v1/admin/agents/:id/verify.
UPDATE agents
   SET operator_verified_at = '2026-12-17T17:00:00.000Z',
       operator_verified_by = 'operator'
 WHERE id IN ('agt_aeefa035b24d0fb1', 'agt_c61310ecfda474e4', 'agt_bce9a2f9a6fb6661', 'agt_10bb1e9268f01017')
   AND operator_verified_at IS NULL;
