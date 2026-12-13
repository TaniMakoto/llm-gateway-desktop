#[tokio::main]
async fn main() -> anyhow::Result<()> {
    llm_gateway_desktop_lib::server::run().await
}
