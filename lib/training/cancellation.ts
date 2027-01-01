// The immutable event is the cancellation record. Alias p is always the owner-scoped plan.
export const cancelledPlan = `EXISTS (SELECT 1 FROM stunna.audit_events c
  WHERE c.athlete_id=p.athlete_id AND c.entity_id=p.id
  AND c.entity_type='planned_session' AND c.operation='cancel_planned_session')`
