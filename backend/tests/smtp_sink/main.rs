//! `smtp_sink --port <port> --dir <directory>`: an SMTP server for the contract runner. It accepts
//! any mail on 127.0.0.1:<port> and writes each one as a JSON file into <directory> (see
//! `vantegrate_core_mailer::SmtpSimulator`). Runs until it is killed; relays nothing.

use std::path::PathBuf;

use vantegrate_core_mailer::SmtpSimulator;

fn arg(name: &str) -> String {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
        .unwrap_or_else(|| {
            eprintln!("usage: smtp_sink --port <port> --dir <directory>");
            std::process::exit(2);
        })
}

#[tokio::main]
async fn main() {
    let port: u16 = arg("--port").parse().expect("--port is a port number");
    let dir = PathBuf::from(arg("--dir"));
    std::fs::create_dir_all(&dir).expect("create the sink directory");
    let addr = format!("127.0.0.1:{port}")
        .parse()
        .expect("loopback address");
    let sink = SmtpSimulator::start_on(addr, Some(dir))
        .await
        .unwrap_or_else(|e| panic!("bind 127.0.0.1:{port}: {e}"));
    println!("smtp_sink listening on 127.0.0.1:{}", sink.port());
    std::future::pending::<()>().await;
}
