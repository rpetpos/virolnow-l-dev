# Scaling Documentation

## Current Production Configuration

| Service | vCPU | Memory | Timeout | Concurrency | Max Instances | Total vCPU Capacity |
|---------|------|--------|---------|-------------|---------------|---------------------|
| video-compositor | 8 | 16Gi | 3600s | 1 | 25 | 200 vCPU |
| video-analyzer | 4 | 8Gi | 3600s | 1 | 50 | 200 vCPU |

| Queue | Location | Max Concurrent | Rate Limit |
|-------|----------|----------------|------------|
| renders-default | us-central1 | 100 | 500/s |
| analysis-default | us-central1 | 100 | 500/s |

## Regional Quota Ceiling

Both services are deployed to `us-central1` with a **200 vCPU regional quota**.

This means:
- **Compositor**: 8 vCPU × 25 instances = 200 vCPU (at ceiling)
- **Analyzer**: 4 vCPU × 50 instances = 200 vCPU (at ceiling)

No further scaling is possible in `us-central1` without a quota increase.

## Monitoring Metrics

### Key Cloud Run Metrics

```
run.googleapis.com/cpu_allocation
run.googleapis.com/mem_allocation
run.googleapis.com/container/instance_count
run.googleapis.com/request_latencies
```

### Alerting Recommendations

1. **Instance count approaching max**: Alert at 80% of max-instances
2. **Request latency spikes**: Alert when p99 > 60s
3. **Error rate**: Alert when 5xx rate > 1%

## Human-in-the-Loop Scaling Commands

### Increase Max Instances (requires quota headroom)

```bash
# Compositor: increase to 30 instances (requires 240 vCPU quota)
gcloud run services update video-compositor \
  --region=us-central1 \
  --max-instances=30

# Analyzer: increase to 60 instances (requires 240 vCPU quota)
gcloud run services update video-analyzer \
  --region=us-central1 \
  --max-instances=60
```

### Verify Current Configuration

```bash
# Check compositor config
gcloud run services describe video-compositor \
  --region=us-central1 \
  --format="yaml(spec.template.spec.containers[0].resources,spec.template.metadata.annotations)"

# Check analyzer config
gcloud run services describe video-analyzer \
  --region=us-central1 \
  --format="yaml(spec.template.spec.containers[0].resources,spec.template.metadata.annotations)"
```

### Check Current Instance Count

```bash
# Real-time instance count
gcloud run services describe video-compositor \
  --region=us-central1 \
  --format="value(status.traffic[0].latestRevision)"
```

## Quota Increase Request Procedure

1. **Calculate required quota**:
   - Compositor: `desired_instances × 8 vCPU`
   - Analyzer: `desired_instances × 4 vCPU`

2. **Request quota increase**:
   - Go to: https://console.cloud.google.com/iam-admin/quotas
   - Filter by: `Service: Cloud Run Admin API`
   - Filter by: `Region: us-central1`
   - Select: `CPU allocation` quota
   - Click "Edit Quotas" and request new limit

3. **Expected timeline**: 24-48 hours for approval

4. **After approval**: Update `--max-instances` in cloudbuild.yaml and redeploy

## Monitoring Gaps

### Current Gaps

1. **No queue age monitoring**: Cannot distinguish healthy buffering from unhealthy backlog
2. **No cross-service correlation**: Hard to trace job from queue → dispatcher → worker
3. **No cost-per-render tracking**: Cannot optimize for cost efficiency

### Recommended Additions

1. Add queue age metric to Cloud Monitoring
2. Implement distributed tracing with Cloud Trace
3. Add cost tracking per render in `cost_tracking` table

## Future Scaling Options

### Option A: Quota-First (Recommended for immediate growth)

Request 400 vCPU quota in `us-central1`:
- Compositor: 50 instances (400 vCPU)
- Analyzer: 100 instances (400 vCPU)

**Pros**: Simple, no architectural changes
**Cons**: Still single-region, quota approval required

### Option B: Multi-Region

Deploy to `us-east1` as secondary region:
- Doubles total capacity immediately
- Provides disaster recovery
- Requires dispatcher routing logic

**Pros**: Immediate capacity, DR capability
**Cons**: Added complexity, potential latency for cross-region DB access

### Option C: Batch-Ready Architecture (Future)

Prepare workers for Cloud Run Jobs execution:
- Keep current HTTP server mode
- Add one-shot job mode capability
- Route long-running work to Jobs

**Pros**: Better cost efficiency for long renders
**Cons**: Requires worker refactoring, new dispatch logic

## Capacity Planning

### Current Theoretical Maximum

| Metric | Compositor | Analyzer |
|--------|------------|----------|
| Max concurrent jobs | 25 | 50 |
| Avg job duration | 5-10 min | 2-5 min |
| Max jobs/hour | 150-300 | 600-1500 |

### Growth Thresholds

| Utilization | Action Required |
|-------------|-----------------|
| 50% | Monitor trends |
| 70% | Plan quota increase |
| 85% | Request quota increase |
| 95% | Emergency: consider multi-region |
