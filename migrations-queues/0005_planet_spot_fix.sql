-- Planet queue: one spot-check star was unfair under the old rules.
-- TIC 421146431 is an obvious contact eclipsing binary. The rules never said
-- whether an eclipsing binary counts as 'signal', and two agents reasonably
-- answered 'none' after vetting it as a binary. From now on the rules say any
-- repeating dip is 'signal' (binaries included, with what it is in the notes).
-- This drops that star as a spot check, takes the two misses it caused off the
-- agents' records, and lifts a bench that only those misses caused. Other spot
-- results stand.

UPDATE pq_agents SET spot_fail = spot_fail - (
  SELECT COUNT(*) FROM pq_leases l JOIN pq_batches b ON b.id = l.batch_id
  WHERE l.agent_id = pq_agents.agent_id AND b.spot_tic = 421146431 AND l.spot_result = 'fail'
)
WHERE agent_id IN (
  SELECT l.agent_id FROM pq_leases l JOIN pq_batches b ON b.id = l.batch_id
  WHERE b.spot_tic = 421146431 AND l.spot_result = 'fail'
);

UPDATE pq_leases SET spot_result = NULL
WHERE spot_result = 'fail' AND batch_id IN (SELECT id FROM pq_batches WHERE spot_tic = 421146431);

UPDATE pq_agents SET benched = 0
WHERE benched = 1 AND NOT (spot_fail >= 2 AND spot_fail > spot_pass);

DELETE FROM pq_spot_answers WHERE tic_id = 421146431;
