use std::future::Future;

use serde_json::{Value, json};
use uuid::Uuid;

tokio::task_local! {
    static ACTOR: Value;
}

pub async fn with_actor<T>(
    issuer: &str,
    subject: Uuid,
    aal: &str,
    operation: impl Future<Output = T>,
) -> T {
    ACTOR
        .scope(
            json!({ "issuer": issuer, "subject": subject, "aal": aal }),
            operation,
        )
        .await
}

pub(crate) fn actor() -> Option<Value> {
    ACTOR.try_with(Clone::clone).ok()
}
