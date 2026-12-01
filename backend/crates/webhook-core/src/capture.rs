use std::future::Future;

use bytes::Bytes;

#[cfg(test)]
mod tests;

pub struct CapturedRequest {
    pub method: String,
    pub target: String,
    pub headers: Vec<CapturedHeader>,
    pub body: Bytes,
}

pub struct CapturedHeader {
    pub name: String,
    pub value: Vec<u8>,
}

pub struct StoreError;

pub enum CaptureError {
    UnknownEndpoint,
    Storage,
}

pub trait CaptureStore: Send + Sync {
    fn insert_for_endpoint(
        &self,
        ingest_key: &str,
        request: CapturedRequest,
    ) -> impl Future<Output = Result<bool, StoreError>> + Send;
}

pub async fn record(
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
