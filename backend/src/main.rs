mod capture;
mod delivery;
mod inspection;
mod installation;
mod notifications;
mod organization;
mod supabase;

use std::{env, net::SocketAddr, path::Path, sync::Arc};

use axum::{Router, extract::DefaultBodyLimit, routing::get};
use tokio::{net::TcpListener, signal, sync::watch};
use webhook_core::delivery::DeliveryService;
use webhook_infra::{delivery::HttpDelivery, postgres::PostgresWebhookStore};

type StartupResult<T> = Result<T, Box<dyn std::error::Error>>;

enum Mode {
    Operator,
    Demo,
}

fn main() -> StartupResult<()> {
    match dotenvy::from_path(".env") {
        Ok(()) => {}
        Err(error) if error.not_found() => {}
        Err(_) => return Err("Could not load the local .env file".into()),
    }

    run()
}

#[tokio::main]
async fn run() -> StartupResult<()> {
    let mode = match env::var("APP_MODE").as_deref() {
        Ok("operator") | Err(env::VarError::NotPresent) => Mode::Operator,
        Ok("demo") => Mode::Demo,
        _ => return Err("APP_MODE must be operator or demo".into()),
    };

    match env::args_os().skip(1).collect::<Vec<_>>().as_slice() {
        [] => {}
        [command] if command == "migrate" => {
            if matches!(mode, Mode::Demo) {
                return Err("Database migrations require operator mode".into());
            }
            let pool = connect_database().await?;
            sqlx::migrate::Migrator::new(Path::new("migrations"))
                .await?
                .run(&pool)
                .await?;
            println!("Database migrations are up to date");
            return Ok(());
        }
        _ => return Err("Usage: webhook-inspector [migrate]".into()),
    }

    let address: SocketAddr = match env::var("WEBHOOK_BIND_ADDR") {
        Ok(address) => address.parse()?,
        Err(env::VarError::NotPresent) => "127.0.0.1:3001".parse()?,
        Err(error) => return Err(error.into()),
    };
    let app = Router::new().route("/health", get(health));
    let listener = TcpListener::bind(address).await?;
    let local_address = listener.local_addr()?;

    if matches!(mode, Mode::Demo) {
        println!("Listening on http://{local_address}");
        axum::serve(listener, app)
            .with_graceful_shutdown(shutdown_signal())
            .await?;
        return Ok(());
    }

    let operator_token = inspection::OperatorToken::from_env()?;
    let github_signing_key = capture::GithubSigningKey::from_env()?;
    let body_limit = match env::var("MAX_CAPTURE_BODY_BYTES") {
        Ok(value) => value
            .parse::<usize>()
            .ok()
            .filter(|limit| (1..=capture::MAX_CAPTURE_BODY_BYTES).contains(limit))
            .ok_or("MAX_CAPTURE_BODY_BYTES must be between 1 and 2097152")?,
        Err(env::VarError::NotPresent) => capture::MAX_CAPTURE_BODY_BYTES,
        Err(_) => return Err("MAX_CAPTURE_BODY_BYTES must be between 1 and 2097152".into()),
    };
    let allowed_destinations = match env::var("WEBHOOK_PRIVATE_DESTINATIONS") {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => String::new(),
        Err(_) => return Err("WEBHOOK_PRIVATE_DESTINATIONS must be valid text".into()),
    };

    let pool = connect_database().await?;
    let supabase = supabase::SupabaseAuth::from_env(pool.clone())?;
    if supabase.is_some() && operator_token.is_none() {
        return Err("Supabase operator access requires OPERATOR_API_TOKEN".into());
    }
    let store = PostgresWebhookStore::new(pool);
    let notifications =
        notifications::Notifications::from_env(store.clone(), address, supabase.is_some())?;
    let sender = Arc::new(HttpDelivery::from_allowlist(&allowed_destinations)?);
    let delivery = DeliveryService::new(Arc::new(store.clone()), sender);
    let operator_routes = inspection::operator_routes(store.clone())
        .merge(delivery::routes(delivery.clone()))
        .merge(organization::routes(store.clone()))
        .layer(DefaultBodyLimit::max(16 * 1024));
    let (operator_routes, capture_store) = match &notifications {
        Some(notifications) => (
            operator_routes.merge(notifications.routes()),
            store.with_notifications(),
        ),
        None => (operator_routes, store),
    };
    let operator_routes = match supabase {
        Some(auth) => auth.protect(operator_routes),
        None => operator_routes.route_layer(axum::middleware::from_fn(
            supabase::reject_individual_session,
        )),
    };
    let app = app
        .merge(capture::routes(
            capture_store,
            body_limit,
            github_signing_key,
        ))
        .merge(inspection::protect(operator_routes, operator_token));

    let (shutdown, receiver) = watch::channel(false);
    let notification_worker =
        notifications.map(|notifications| tokio::spawn(notifications.run(receiver.clone())));
    let worker = tokio::spawn(delivery::run_worker(delivery, receiver));
    println!("Listening on http://{local_address}");
    let server = axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            let _ = shutdown.send(true);
        })
        .await;
    worker.await?;
    if let Some(worker) = notification_worker {
        worker.await?;
    }
    server?;
    Ok(())
}

async fn connect_database() -> StartupResult<sqlx::PgPool> {
    let database_url = env::var("DATABASE_URL").map_err(|_| "DATABASE_URL must be set")?;
    sqlx::PgPool::connect(&database_url)
        .await
        .map_err(|_| "Could not connect to PostgreSQL".into())
}

async fn shutdown_signal() {
    async fn ctrl_c() {
        if signal::ctrl_c().await.is_err() {
            eprintln!("Could not wait for Ctrl+C");
        }
    }

    #[cfg(unix)]
    if let Ok(mut terminate) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
        tokio::select! {
            () = ctrl_c() => {}
            _ = terminate.recv() => {}
        }
        return;
    }
    ctrl_c().await;
}

async fn health() -> &'static str {
    "ok"
}
