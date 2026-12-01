mod capture;
mod inspection;

use axum::{Router, routing::get};
use tokio::net::TcpListener;
use webhook_infra::postgres::PostgresWebhookStore;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    match dotenvy::from_path(".env") {
        Ok(()) => {}
        Err(error) if error.not_found() => {}
        Err(_) => return Err("Could not load the local .env file".into()),
    }

    run()
}

#[tokio::main]
async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let operator_token = inspection::OperatorToken::from_env()?;
    let database_url = std::env::var("DATABASE_URL")?;
    let pool = sqlx::PgPool::connect(&database_url).await?;
    let result: i32 = sqlx::query_scalar("SELECT 1").fetch_one(&pool).await?;
    println!("PostgreSQL check returned {result}");

    let store = PostgresWebhookStore::new(pool);
    let app = Router::new()
        .route("/health", get(health))
        .merge(capture::routes(store.clone()))
        .merge(inspection::routes(store, operator_token));
    let listener = TcpListener::bind("127.0.0.1:3001").await?;

    println!("Listening on http://127.0.0.1:3001");
    axum::serve(listener, app).await?;
    Ok(())
}

async fn health() -> &'static str {
    "ok"
}
