use axum::{
    Router,
    body::Bytes,
    extract::{DefaultBodyLimit, OriginalUri, Path, State},
    http::{HeaderMap, Method, StatusCode},
    routing::any,
};

use webhook_core::capture::{CaptureError, CaptureStore, CapturedHeader, CapturedRequest, record};

mod github;
#[cfg(test)]
mod tests;

pub(crate) use github::GithubSigningKey;

pub(crate) const MAX_CAPTURE_BODY_BYTES: usize = 2 * 1024 * 1024;

pub(crate) fn routes<S: CaptureStore + Clone + 'static>(
    store: S,
    body_limit: usize,
    github_signing_key: Option<GithubSigningKey>,
) -> Router {
    Router::new()
        .route(
            "/webhooks/{ingest_key}",
            any(capture::<S>).layer(DefaultBodyLimit::max(body_limit)),
        )
        .with_state((store, github_signing_key))
}

async fn capture<S: CaptureStore>(
    State((store, github_signing_key)): State<(S, Option<GithubSigningKey>)>,
    Path(ingest_key): Path<String>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> StatusCode {
    if let Some(signing_key) = github_signing_key
        && !signing_key.verifies(&ingest_key, &headers, &body)
    {
        return StatusCode::FORBIDDEN;
    }

    let request = CapturedRequest {
        method: method.to_string(),
        target: uri.to_string(),
        headers: headers
            .iter()
            .map(|(name, value)| CapturedHeader {
                name: name.as_str().to_owned(),
                value: value.as_bytes().to_vec(),
            })
            .collect(),
        body,
    };

    match record(&store, &ingest_key, request).await {
        Ok(()) => StatusCode::ACCEPTED,
        Err(CaptureError::UnknownEndpoint) => StatusCode::NOT_FOUND,
        Err(CaptureError::Storage) => {
            eprintln!("Could not persist webhook capture");
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}
