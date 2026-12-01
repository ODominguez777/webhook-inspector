use std::{
    future::{Future, ready},
    pin::pin,
    task::{Context, Poll, Waker},
};

use super::{CaptureError, CaptureStore, CapturedRequest, StoreError, record};

struct TestStore(Option<bool>);

impl CaptureStore for TestStore {
    fn insert_for_endpoint(
        &self,
        _ingest_key: &str,
        _request: CapturedRequest,
    ) -> impl Future<Output = Result<bool, StoreError>> + Send {
        ready(self.0.ok_or(StoreError))
    }
}

fn record_with(store: TestStore) -> Result<(), CaptureError> {
    let request = CapturedRequest {
        method: "POST".into(),
        target: "/webhooks/example".into(),
        headers: Vec::new(),
        body: bytes::Bytes::new(),
    };
    let mut record = pin!(record(&store, "example", request));
    let Poll::Ready(result) = record
        .as_mut()
        .poll(&mut Context::from_waker(Waker::noop()))
    else {
        panic!("the in-memory store always returns a result immediately");
    };
    result
}

#[test]
fn accepts_a_persisted_capture() {
    assert!(record_with(TestStore(Some(true))).is_ok());
}

#[test]
fn reports_an_unknown_endpoint() {
    assert!(matches!(
        record_with(TestStore(Some(false))),
        Err(CaptureError::UnknownEndpoint)
    ));
}

#[test]
fn reports_a_storage_failure() {
    assert!(matches!(
        record_with(TestStore(None)),
        Err(CaptureError::Storage)
    ));
}
