# Operations Runbook

## Quick Health Checks

### Cloud Run Services

```bash
# Check compositor status
gcloud run services describe video-compositor \
  --region=us-central1 \
  --format="table(status.conditions[0].type,status.conditions[0].status,status.url)"

# Check analyzer status
gcloud run services describe video-analyzer \
  --region=us-central1 \
  --format="table(status.conditions[0].type,status.conditions[0].status,status.url)"

# Check recent logs (last 10 minutes)
gcloud logging read "resource.type=cloud_run_revision AND resource.labels.service_name=video-compositor" \
  --limit=50 \
  --format="table(timestamp,severity,textPayload)"
```

### Cloud Tasks Queues

```bash
# Check renders queue
gcloud tasks queues describe renders-default \
  --location=us-central1 \
  --format="yaml(state,rateLimits,retryConfig)"

# Check analysis queue
gcloud tasks queues describe analysis-default \
  --location=us-central1 \
  --format="yaml(state,rateLimits,retryConfig)"

# List pending tasks (first 10)
gcloud tasks list \
  --queue=renders-default \
  --location=us-central1 \
  --limit=10
```

### Database Health

```sql
-- Check render queue status
SELECT status, COUNT(*) as count
FROM render_queue
WHERE created_at > NOW() - INTERVAL '1 hour'
GROUP BY status;

-- Check for stuck jobs (claimed but not progressing)
SELECT id, status, claimed_at, attempts
FROM render_queue
WHERE status = 'processing'
  AND claimed_at < NOW() - INTERVAL '30 minutes';

-- Check clip processing status
SELECT status, COUNT(*) as count
FROM clips
WHERE created_at > NOW() - INTERVAL '1 hour'
GROUP BY status;
```

## Common Issues

### Issue: Renders stuck in "processing"

**Symptoms**: Jobs claimed but never complete, no heartbeat updates

**Diagnosis**:
```sql
SELECT id, claimed_at, compositor_heartbeat_at, attempts
FROM render_queue
WHERE status = 'processing'
ORDER BY claimed_at ASC;
```

**Resolution**:
1. Check Cloud Run logs for errors
2. If worker crashed, job will auto-retry after timeout
3. If systemic, see Emergency Scale Down section

### Issue: High queue latency

**Symptoms**: Jobs waiting long time before being claimed

**Diagnosis**:
```bash
# Check instance count vs max
gcloud run services describe video-compositor \
  --region=us-central1 \
  --format="yaml(spec.template.metadata.annotations['autoscaling.knative.dev/maxScale'])"
```

**Resolution**:
1. If at max instances, consider quota increase (see SCALING.md)
2. Check for slow individual jobs blocking capacity

### Issue: Analysis failures

**Symptoms**: Clips stuck in "analyzing" or "error" status

**Diagnosis**:
```sql
SELECT id, status, error_message, processing_attempt
FROM clips
WHERE status IN ('analyzing', 'error')
  AND created_at > NOW() - INTERVAL '1 hour';
```

**Resolution**:
1. Check video-analyzer logs for specific errors
2. Verify GCS access permissions
3. Check Vertex AI API quota

---

## ⚠️ EMERGENCY ONLY ⚠️

> **WARNING**: The commands below will cause service degradation or outage.
> Only use during active incidents when normal operations have failed.
> Always execute rollback commands immediately after the incident is resolved.

---

### Force Scale Down

> **DANGER**: This will reject new requests and may cause job failures.
> Only use if runaway costs or cascading failures are occurring.

```bash
# EMERGENCY: Scale compositor to 0 (STOPS ALL RENDERS)
gcloud run services update video-compositor \
  --region=us-central1 \
  --max-instances=0

# IMMEDIATE ROLLBACK (run as soon as incident is resolved):
gcloud run services update video-compositor \
  --region=us-central1 \
  --max-instances=25
```

```bash
# EMERGENCY: Scale analyzer to 0 (STOPS ALL ANALYSIS)
gcloud run services update video-analyzer \
  --region=us-central1 \
  --max-instances=0

# IMMEDIATE ROLLBACK (run as soon as incident is resolved):
gcloud run services update video-analyzer \
  --region=us-central1 \
  --max-instances=50
```

### Queue Pause

> **DANGER**: Pausing queues will cause task delivery to stop.
> Tasks will accumulate and may hit retention limits (7 days default).

```bash
# EMERGENCY: Pause renders queue
gcloud tasks queues pause renders-default \
  --location=us-central1

# IMMEDIATE ROLLBACK:
gcloud tasks queues resume renders-default \
  --location=us-central1
```

```bash
# EMERGENCY: Pause analysis queue
gcloud tasks queues pause analysis-default \
  --location=us-central1

# IMMEDIATE ROLLBACK:
gcloud tasks queues resume analysis-default \
  --location=us-central1
```

### Queue Purge

> **DANGER**: This PERMANENTLY DELETES all pending tasks.
> Jobs will need to be manually re-queued. DATA LOSS WILL OCCUR.

```bash
# EMERGENCY: Purge renders queue (DELETES ALL PENDING RENDERS)
gcloud tasks queues purge renders-default \
  --location=us-central1

# NO ROLLBACK POSSIBLE - tasks are permanently deleted
# Manual recovery required: re-trigger affected projects
```

---

## Post-Incident Checklist

After any emergency action:

- [ ] Execute rollback commands
- [ ] Verify services are healthy (Quick Health Checks above)
- [ ] Check for failed jobs that need retry
- [ ] Update `render_queue` status for any orphaned jobs
- [ ] Notify affected users if renders were lost
- [ ] Document incident in team channel
- [ ] Schedule post-mortem if significant impact

## Useful Links

- [Cloud Run Console](https://console.cloud.google.com/run?project=viralnowapp)
- [Cloud Tasks Console](https://console.cloud.google.com/cloudtasks?project=viralnowapp)
- [Cloud Logging](https://console.cloud.google.com/logs?project=viralnowapp)
- [Supabase Dashboard](https://supabase.com/dashboard)
