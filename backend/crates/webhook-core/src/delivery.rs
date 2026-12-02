use std::{
    future::Future,
    str::FromStr,
    sync::Arc,
    time::{Duration, Instant},
};

use bytes::Bytes;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::capture::CapturedHeader;

const DELIVERY_WINDOW: Duration = Duration::from_secs(8);
const LEASE_DURATION: Duration = Duration::from_secs(30);
const ATTEMPT_PAGE_LIMIT: usize = 100;

pub struct ForwardDestination {
    pub url: String,
    pub enabled: bool,
}

#[derive(Clone, Copy)]
pub enum DeliveryTrigger {
    Forward,
    Replay,
}

impl DeliveryTrigger {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Forward => "forward",
            Self::Replay => "replay",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryState {
    Queued,
    Sending,
    Succeeded,
    Failed,
    Unknown,
}

impl DeliveryState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Sending => "sending",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug)]
pub struct ParseDeliveryStateError;

impl FromStr for DeliveryState {
    type Err = ParseDeliveryStateError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "queued" => Ok(Self::Queued),
            "sending" => Ok(Self::Sending),
            "succeeded" => Ok(Self::Succeeded),
            "failed" => Ok(Self::Failed),
            "unknown" => Ok(Self::Unknown),
            _ => Err(ParseDeliveryStateError),
        }
    }
}

pub struct DeliveryAttempt {
    pub id: Uuid,
    pub event_id: Uuid,
    pub trigger: DeliveryTrigger,
    pub destination_url: String,
    pub state: DeliveryState,
    pub queued_at: OffsetDateTime,
    pub started_at: Option<OffsetDateTime>,
    pub finished_at: Option<OffsetDateTime>,
    pub response_status: Option<u16>,
    pub error_kind: Option<DeliveryErrorKind>,
}

pub struct DeliveryAttemptPage {
    pub attempts: Vec<DeliveryAttempt>,
    pub next_before: Option<Uuid>,
}

pub struct ReplayAttempt {
    pub id: Uuid,
    pub state: DeliveryState,
}

pub struct OutboundEvent {
    pub destination_url: String,
    pub method: String,
    pub headers: Vec<CapturedHeader>,
    pub body: Bytes,
}

pub struct ClaimedAttempt {
    pub id: Uuid,
    pub lease_owner: Uuid,
    pub event: OutboundEvent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryErrorKind {
    InvalidDestination,
    BlockedDestination,
    DnsResolution,
    InvalidRequest,
    ClientSetup,
    Connection,
    Timeout,
    ConnectionInterrupted,
    LeaseExpired,
}

impl DeliveryErrorKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidDestination => "invalid_destination",
            Self::BlockedDestination => "blocked_destination",
            Self::DnsResolution => "dns_resolution",
            Self::InvalidRequest => "invalid_request",
            Self::ClientSetup => "client_setup",
            Self::Connection => "connection",
            Self::Timeout => "timeout",
            Self::ConnectionInterrupted => "connection_interrupted",
            Self::LeaseExpired => "lease_expired",
        }
    }
}

impl FromStr for DeliveryErrorKind {
    type Err = DeliveryStoreError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "invalid_destination" => Ok(Self::InvalidDestination),
            "blocked_destination" => Ok(Self::BlockedDestination),
            "dns_resolution" => Ok(Self::DnsResolution),
            "invalid_request" => Ok(Self::InvalidRequest),
            "client_setup" => Ok(Self::ClientSetup),
            "connection" => Ok(Self::Connection),
            "timeout" => Ok(Self::Timeout),
            "connection_interrupted" => Ok(Self::ConnectionInterrupted),
            "lease_expired" => Ok(Self::LeaseExpired),
            _ => Err(DeliveryStoreError::Unavailable),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryOutcome {
    Response(u16),
    NotSent(DeliveryErrorKind),
    Uncertain(DeliveryErrorKind),
}

impl DeliveryOutcome {
    pub const fn state(self) -> DeliveryState {
        match self {
            Self::Response(200..=299) => DeliveryState::Succeeded,
            Self::Response(_) | Self::NotSent(_) => DeliveryState::Failed,
            Self::Uncertain(_) => DeliveryState::Unknown,
        }
    }
}

#[derive(Debug)]
pub enum DeliveryStoreError {
    NotFound,
    NoEnabledDestination,
    InvalidAttemptCursor,
    Unavailable,
}

#[derive(Debug)]
pub enum SetDestinationError {
    Destination(DeliveryErrorKind),
    Store(DeliveryStoreError),
}

pub trait DeliveryStore: Send + Sync {
    fn destination(
        &self,
        endpoint_id: Uuid,
    ) -> impl Future<Output = Result<Option<ForwardDestination>, DeliveryStoreError>> + Send;

    fn save_destination(
        &self,
        endpoint_id: Uuid,
        destination: ForwardDestination,
    ) -> impl Future<Output = Result<ForwardDestination, DeliveryStoreError>> + Send;

    fn attempts(
        &self,
        event_id: Uuid,
        before: Option<Uuid>,
        limit: i64,
    ) -> impl Future<Output = Result<Vec<DeliveryAttempt>, DeliveryStoreError>> + Send;

    fn enqueue_replay(
        &self,
        event_id: Uuid,
        replay_key: Uuid,
    ) -> impl Future<Output = Result<ReplayAttempt, DeliveryStoreError>> + Send;

    fn claim_next(
        &self,
        lease: Duration,
    ) -> impl Future<Output = Result<Option<ClaimedAttempt>, DeliveryStoreError>> + Send;

    fn finish(
        &self,
        id: Uuid,
        lease_owner: Uuid,
        outcome: DeliveryOutcome,
    ) -> impl Future<Output = Result<(), DeliveryStoreError>> + Send;

    fn expire_leases(&self) -> impl Future<Output = Result<(), DeliveryStoreError>> + Send;
}

pub trait DeliverySender: Send + Sync {
    fn validate_destination(
        &self,
        url: &str,
    ) -> impl Future<Output = Result<(), DeliveryErrorKind>> + Send;

    fn send(
        &self,
        event: OutboundEvent,
        deadline: Instant,
    ) -> impl Future<Output = DeliveryOutcome> + Send;
}

pub struct DeliveryService<S, T> {
    store: Arc<S>,
    sender: Arc<T>,
}

impl<S, T> Clone for DeliveryService<S, T> {
    fn clone(&self) -> Self {
        Self {
            store: Arc::clone(&self.store),
            sender: Arc::clone(&self.sender),
        }
    }
}

impl<S: DeliveryStore, T: DeliverySender> DeliveryService<S, T> {
    pub fn new(store: Arc<S>, sender: Arc<T>) -> Self {
        Self { store, sender }
    }

    pub async fn destination(
        &self,
        endpoint_id: Uuid,
    ) -> Result<Option<ForwardDestination>, DeliveryStoreError> {
        self.store.destination(endpoint_id).await
    }

    pub async fn set_destination(
        &self,
        endpoint_id: Uuid,
        destination: ForwardDestination,
    ) -> Result<ForwardDestination, SetDestinationError> {
        // Turning off an existing destination must work even when its DNS has stopped resolving.
        let disabling_existing = !destination.enabled
            && self
                .store
                .destination(endpoint_id)
                .await
                .map_err(SetDestinationError::Store)?
                .is_some_and(|current| current.url == destination.url);
        if !disabling_existing {
            self.sender
                .validate_destination(&destination.url)
                .await
                .map_err(SetDestinationError::Destination)?;
        }
        self.store
            .save_destination(endpoint_id, destination)
            .await
            .map_err(SetDestinationError::Store)
    }

    pub async fn attempts(
        &self,
        event_id: Uuid,
        before: Option<Uuid>,
    ) -> Result<DeliveryAttemptPage, DeliveryStoreError> {
        let mut attempts = self
            .store
            .attempts(event_id, before, ATTEMPT_PAGE_LIMIT as i64 + 1)
            .await?;
        let next_before = if attempts.len() > ATTEMPT_PAGE_LIMIT {
            attempts.truncate(ATTEMPT_PAGE_LIMIT);
            attempts.last().map(|attempt| attempt.id)
        } else {
            None
        };
        Ok(DeliveryAttemptPage {
            attempts,
            next_before,
        })
    }

    pub async fn replay(
        &self,
        event_id: Uuid,
        replay_key: Uuid,
    ) -> Result<ReplayAttempt, DeliveryStoreError> {
        self.store.enqueue_replay(event_id, replay_key).await
    }

    pub async fn process_next(&self) -> Result<bool, DeliveryStoreError> {
        self.store.expire_leases().await?;
        // Starting the window before the claim also accounts for database delays.
        let deadline = Instant::now() + DELIVERY_WINDOW;
        let Some(ClaimedAttempt {
            id,
            lease_owner,
            event,
        }) = self.store.claim_next(LEASE_DURATION).await?
        else {
            return Ok(false);
        };
        let outcome = self.sender.send(event, deadline).await;
        self.store.finish(id, lease_owner, outcome).await?;
        Ok(true)
    }
}
