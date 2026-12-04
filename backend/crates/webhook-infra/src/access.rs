use std::future::Future;

use serde_json::{Value, json};
use uuid::Uuid;

tokio::task_local! {
    static ACTOR: Value;
}

pub async fn with_actor<T>(
    issuer: &str,
    subject: Uuid,
    verified_totp: bool,
    operation: impl Future<Output = T>,
) -> T {
    // Database authorization treats AAL2 as proof of TOTP, not a generic second factor.
    let aal = if verified_totp { "aal2" } else { "aal1" };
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
