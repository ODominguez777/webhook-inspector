use axum::{Router, routing::get};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let database_url = std::env::var("DATABASE_URL")?;
    let pool = sqlx::PgPool::connect(&database_url).await?;
    let result: i32 = sqlx::query_scalar("SELECT 1").fetch_one(&pool).await?;
    println!("PostgreSQL check returned {result}");
    let app = Router::new().route("/health", get(health));
    let listener = TcpListener::bind("127.0.0.1:3001").await?;

    println!("Listening on http://127.0.0.1:3001");
    axum::serve(listener, app).await?;
    Ok(())
}

async fn health() -> &'static str {
    "ok"
}
