use axum::{Router, routing::get};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let app = Router::new().route("/health", get(health));
    let listener = TcpListener::bind("127.0.0.1:3001").await?;

    println!("Listening on http://127.0.0.1:3001");
    axum::serve(listener, app).await
}

async fn health() -> &'static str {
    "ok"
}