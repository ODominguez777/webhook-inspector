pub(crate) mod http;
pub(crate) mod postgres;

use std::future::Future;

use bytes::Bytes;

pub(crate) struct CapturedRequest {
    method: String,
    target: String,
    headers: Vec<CapturedHeader>,
    body: Bytes,
}

struct CapturedHeader {
    name: String,
    value: Vec<u8>,
}

pub(crate) struct StoreError;

enum CaptureError {
    UnknownEndpoint,
    Storage,
}

pub(crate) trait CaptureStore: Send + Sync {
    fn insert_for_endpoint(
        &self,
        ingest_key: &str,
        request: CapturedRequest,
    ) -> impl Future<Output = Result<bool, StoreError>> + Send;
}

async fn record(
    store: &impl CaptureStore,
    ingest_key: &str,
    request: CapturedRequest,
) -> Result<(), CaptureError> {
    match store.insert_for_endpoint(ingest_key, request).await {
        Ok(true) => Ok(()),
        Ok(false) => Err(CaptureError::UnknownEndpoint),
        Err(StoreError) => Err(CaptureError::Storage),
    }
}
