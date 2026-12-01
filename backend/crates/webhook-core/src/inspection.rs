use std::future::Future;

use time::OffsetDateTime;
use uuid::Uuid;

const RECENT_EVENT_LIMIT: i64 = 50;

pub struct EventSummary {
    pub id: Uuid,
    pub endpoint_id: Uuid,
    pub method: String,
    pub received_at: OffsetDateTime,
}

pub struct InspectionError;

pub trait InspectionStore: Send + Sync {
    fn list_recent(
        &self,
        limit: i64,
    ) -> impl Future<Output = Result<Vec<EventSummary>, InspectionError>> + Send;
}

pub async fn recent_events(
    store: &impl InspectionStore,
) -> Result<Vec<EventSummary>, InspectionError> {
    store.list_recent(RECENT_EVENT_LIMIT).await
}
