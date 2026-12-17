//! Tests for `Module::on_open`, `Module::on_second_launch`, activation
//! deduplication, and macOS desktop open activations.

use std::ffi::OsString;
use std::num::NonZeroU64;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use oxreact_native::bridge::{
    NativeDispatcher, NativeHost, OpenWindowReply, ShellEvent, ShellReply, ShellRequest, ShellValue,
};
use oxreact_native::{
    dispatcher, Activation, ActivationSource, AppWindowId, DialogRequest, Dispatcher, OpenTarget,
    WindowOp, WindowOptions,
};

use crate::registry::Registry;
use crate::windows::{file_targets, plan_activation};

const WAIT: Duration = Duration::from_secs(3);

/// An absolute path, on this platform, for a test file that does not exist.
fn abs(name: &str) -> String {
    if cfg!(windows) {
        format!(r"C:\excal-test\{name}")
    } else {
        format!("/tmp/{name}")
    }
}

/// The page URL the host gives the window for `abs(name)`.
fn url_of(name: &str) -> String {
    if cfg!(windows) {
        format!("/?path=C%3A%5Cexcal-test%5C{name}")
    } else {
        format!("/?path=/tmp/{name}")
    }
}

fn desktop_activation(id: u64, files: &[&str]) -> Activation {
    Activation {
        id,
        source: ActivationSource::Desktop,
        argv: Vec::new(),
        cwd: None,
        targets: files
            .iter()
            .map(|path| OpenTarget::File(PathBuf::from(path)))
            .collect(),
    }
}

fn second_launch(id: u64, cwd: &str, files: &[&str]) -> Activation {
    Activation {
        id,
        source: ActivationSource::SecondLaunch,
        argv: files.iter().map(OsString::from).collect(),
        cwd: Some(PathBuf::from(cwd)),
        targets: files
            .iter()
            .map(|path| OpenTarget::File(PathBuf::from(path)))
            .collect(),
    }
}

#[test]
fn plan_activation_routes_desktop_open_with_empty_argv_and_null_cwd() {
    let registry: Registry<u32> = Registry::default();
    let launch = desktop_activation(
        2,
        &[
            "/Users/alice/Documents/diagram.excalidraw",
            "/Users/alice/Documents/second.excalidraw",
        ],
    );

    assert_eq!(
        file_targets(&launch),
        vec![
            PathBuf::from("/Users/alice/Documents/diagram.excalidraw"),
            PathBuf::from("/Users/alice/Documents/second.excalidraw"),
        ]
    );
    assert_eq!(
        plan_activation(&registry, &launch),
        vec![
            Some(PathBuf::from("/Users/alice/Documents/diagram.excalidraw")),
            Some(PathBuf::from("/Users/alice/Documents/second.excalidraw")),
        ]
    );
}

#[test]
fn plan_activation_dedupes_same_activation_id_across_callbacks() {
    let registry: Registry<u32> = Registry::default();
    let launch = second_launch(5, "/work", &["/work/a.excalidraw"]);

    assert_eq!(
        plan_activation(&registry, &launch),
        vec![Some(PathBuf::from("/work/a.excalidraw"))]
    );
    assert!(
        plan_activation(&registry, &launch).is_empty(),
        "second callback with the same activation id must be ignored"
    );

    let next = second_launch(6, "/work", &["/work/a.excalidraw"]);
    assert_eq!(
        plan_activation(&registry, &next),
        vec![Some(PathBuf::from("/work/a.excalidraw"))]
    );
}

#[test]
fn plan_activation_skips_initial_and_empty_desktop_but_opens_empty_second_launch() {
    let registry: Registry<u32> = Registry::default();

    let initial = Activation {
        id: 1,
        source: ActivationSource::Initial,
        argv: vec![OsString::from("/tmp/startup.excalidraw")],
        cwd: Some(PathBuf::from("/tmp")),
        targets: vec![OpenTarget::File(PathBuf::from("/tmp/startup.excalidraw"))],
    };
    assert!(plan_activation(&registry, &initial).is_empty());

    let url_only_desktop = Activation {
        id: 2,
        source: ActivationSource::Desktop,
        argv: Vec::new(),
        cwd: None,
        targets: vec![OpenTarget::Url("excal://ignored".into())],
    };
    assert!(plan_activation(&registry, &url_only_desktop).is_empty());

    let empty_second = Activation {
        id: 3,
        source: ActivationSource::SecondLaunch,
        argv: Vec::new(),
        cwd: Some(PathBuf::from("/tmp")),
        targets: Vec::new(),
    };
    assert_eq!(plan_activation(&registry, &empty_second), vec![None]);
}

#[derive(Debug, PartialEq, Eq)]
enum HostEvent {
    Opened { label: String, url: String },
    Focused { label: String },
}

type OpenCompletion = Box<dyn FnOnce() + Send>;
type OpenGate = Arc<Mutex<Option<Sender<OpenCompletion>>>>;

struct FakeHost {
    label: String,
    dispatcher: Arc<OnceLock<Weak<Dispatcher>>>,
    next_id: Arc<AtomicU64>,
    events: Sender<HostEvent>,
    /// When set, `open_window` hands the reply closure here instead of completing immediately.
    gate: OpenGate,
}

impl FakeHost {
    fn root() -> (Arc<Self>, Receiver<HostEvent>, OpenGate) {
        let (tx, rx) = mpsc::channel();
        let gate = Arc::new(Mutex::new(None));
        let host = Arc::new(Self {
            label: "main".into(),
            dispatcher: Arc::new(OnceLock::new()),
            next_id: Arc::new(AtomicU64::new(2)),
            events: tx,
            gate: Arc::clone(&gate),
        });
        (host, rx, gate)
    }

    fn bind_dispatcher(&self, d: &Arc<Dispatcher>) {
        let _ = self.dispatcher.set(Arc::downgrade(d));
    }

    fn child(&self, label: String) -> Arc<Self> {
        Arc::new(Self {
            label,
            dispatcher: Arc::clone(&self.dispatcher),
            next_id: Arc::clone(&self.next_id),
            events: self.events.clone(),
            gate: Arc::clone(&self.gate),
        })
    }
}

impl NativeHost for FakeHost {
    fn label(&self) -> Option<&str> {
        Some(&self.label)
    }

    fn open_window(&self, options: WindowOptions, reply: OpenWindowReply) {
        let label = options.label.unwrap_or_else(|| "unnamed".into());
        let url = options.url.unwrap_or_default();
        let id = AppWindowId(
            NonZeroU64::new(self.next_id.fetch_add(1, Ordering::SeqCst)).expect("non-zero id"),
        );
        let child = self.child(label.clone());
        let dispatcher = self
            .dispatcher
            .get()
            .and_then(Weak::upgrade)
            .expect("dispatcher bound");
        let events = self.events.clone();
        let complete: OpenCompletion = Box::new(move || {
            let _ = dispatcher.bind_window(id, child);
            let _ = events.send(HostEvent::Opened { label, url });
            reply(Ok(id));
        });
        if let Some(gate) = self.gate.lock().unwrap().as_ref() {
            let _ = gate.send(complete);
        } else {
            complete();
        }
    }

    fn shell(&self, request: ShellRequest, reply: ShellReply) {
        match request {
            ShellRequest::InitialActivation => reply(Ok(ShellValue::InitialActivation(None))),
            _ => reply(Err(oxreact_native::ShellError::Unsupported)),
        }
    }

    fn window(&self, op: WindowOp) {
        if matches!(op, WindowOp::Focus) {
            let _ = self.events.send(HostEvent::Focused {
                label: self.label.clone(),
            });
        }
    }

    fn dialog(&self, _request: DialogRequest) -> Option<Vec<PathBuf>> {
        None
    }

    fn open_external(&self, _url: &str) -> Result<(), String> {
        Ok(())
    }
}

fn start_test_dispatcher() -> (Arc<Dispatcher>, Receiver<HostEvent>, OpenGate) {
    let (host, events, gate) = FakeHost::root();
    let d = dispatcher(crate::modules());
    host.bind_dispatcher(&d);
    d.start(host, &["excal".into()]);
    (d, events, gate)
}

#[test]
fn on_open_routes_desktop_files_and_focuses_existing_window() {
    let (d, events, _gate) = start_test_dispatcher();

    let desktop = desktop_activation(10, &[abs("excal-a.excalidraw").as_str(), abs("excal-b.excalidraw").as_str()]);
    assert!(d.shell_event(&ShellEvent::Activation(desktop)));

    let first = events.recv_timeout(WAIT).expect("first desktop window");
    let second = events.recv_timeout(WAIT).expect("second desktop window");
    let first_label = match first {
        HostEvent::Opened { label, url } => {
            assert_eq!(url, url_of("excal-a.excalidraw"));
            label
        }
        other => panic!("expected Opened, got {other:?}"),
    };
    match second {
        HostEvent::Opened { url, .. } => assert_eq!(url, url_of("excal-b.excalidraw")),
        other => panic!("expected Opened, got {other:?}"),
    }

    let reopen = desktop_activation(11, &[abs("excal-a.excalidraw").as_str()]);
    assert!(d.shell_event(&ShellEvent::Activation(reopen)));
    assert_eq!(
        events.recv_timeout(WAIT).expect("focus existing window"),
        HostEvent::Focused { label: first_label }
    );
    assert!(
        events.recv_timeout(Duration::from_millis(200)).is_err(),
        "focus must not open a duplicate window"
    );
}

#[test]
fn second_launch_through_both_callbacks_opens_once_and_initial_is_skipped() {
    let (d, events, _gate) = start_test_dispatcher();

    // A SecondLaunch with a file target triggers BOTH on_open and on_second_launch
    // in Oxreact with the same activation id: only ONE window may open.
    let both = second_launch(12, "/tmp", &[abs("excal-c.excalidraw").as_str()]);
    assert!(d.shell_event(&ShellEvent::Activation(both)));
    match events.recv_timeout(WAIT).expect("single window for c") {
        HostEvent::Opened { url, .. } => assert_eq!(url, url_of("excal-c.excalidraw")),
        other => panic!("expected Opened, got {other:?}"),
    }
    assert!(
        events.recv_timeout(Duration::from_millis(200)).is_err(),
        "activation arriving via both on_open and on_second_launch must not open two windows"
    );

    // Initial activation delivered to on_open must not open a duplicate window.
    let initial = Activation {
        id: 1,
        source: ActivationSource::Initial,
        argv: vec![OsString::from("/tmp/excal-init.excalidraw")],
        cwd: Some(PathBuf::from("/tmp")),
        targets: vec![OpenTarget::File(PathBuf::from(
            "/tmp/excal-init.excalidraw",
        ))],
    };
    assert!(d.shell_event(&ShellEvent::Activation(initial)));
    assert!(
        events.recv_timeout(Duration::from_millis(200)).is_err(),
        "initial activation is owned by on_setup"
    );
}

#[test]
fn on_open_dedupes_in_flight_window_creation_for_same_file() {
    let (d, events, gate) = start_test_dispatcher();

    let (gate_tx, gate_rx) = mpsc::channel();
    *gate.lock().unwrap() = Some(gate_tx);

    assert!(d.shell_event(&ShellEvent::Activation(desktop_activation(
        20,
        &[abs("excal-inflight.excalidraw").as_str()]
    ))));
    let finish_first = gate_rx.recv_timeout(WAIT).expect("first open in flight");

    // Second desktop open with a new activation id arrives while the first is still creating.
    assert!(d.shell_event(&ShellEvent::Activation(desktop_activation(
        21,
        &[abs("excal-inflight.excalidraw").as_str()]
    ))));
    assert!(
        gate_rx.recv_timeout(Duration::from_millis(200)).is_err(),
        "in-flight open must block duplicate window creation"
    );

    finish_first();
    match events.recv_timeout(WAIT).expect("window opened once") {
        HostEvent::Opened { url, .. } => assert_eq!(url, url_of("excal-inflight.excalidraw")),
        other => panic!("expected Opened, got {other:?}"),
    }
    assert!(events.recv_timeout(Duration::from_millis(200)).is_err());
}
