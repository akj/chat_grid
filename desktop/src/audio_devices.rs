//! Stable backend device identities, independent of friendly names and list ordering.
use rodio::cpal::{
    self,
    traits::{DeviceTrait, HostTrait},
};

#[derive(Clone, Copy)]
pub enum Flow {
    Input,
    Output,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeviceChoice {
    pub id: Option<String>,
    pub label: String,
}

pub fn choices(flow: Flow, selected: Option<&str>) -> Vec<DeviceChoice> {
    let host = cpal::default_host();
    let devices = match flow {
        Flow::Input => host.input_devices(),
        Flow::Output => host.output_devices(),
    };
    let mut choices: Vec<_> = devices
        .into_iter()
        .flatten()
        .filter_map(|device| {
            Some(DeviceChoice {
                id: Some(device.id().ok()?.to_string()),
                label: device.to_string(),
            })
        })
        .collect();
    choices.sort_by_key(|choice| choice.label.to_lowercase());
    choices.dedup_by(|a, b| a.id == b.id);
    choices.insert(
        0,
        DeviceChoice {
            id: None,
            label: "System default".into(),
        },
    );
    if let Some(id) = selected.filter(|id| {
        !choices
            .iter()
            .any(|choice| choice.id.as_deref() == Some(id))
    }) {
        choices.push(DeviceChoice {
            id: Some(id.into()),
            label: "Selected device unavailable (using system default)".into(),
        });
    }
    choices
}

/// Missing saved identities fall back to the current system default; identities are never names.
pub fn resolve(flow: Flow, selected: Option<&str>) -> Result<(cpal::Device, bool), String> {
    let host = cpal::default_host();
    if let Some(device) = selected
        .and_then(|id| id.parse().ok())
        .and_then(|id| host.device_by_id(&id))
    {
        let supported = match flow {
            Flow::Input => device.supports_input(),
            Flow::Output => device.supports_output(),
        };
        if supported {
            return Ok((device, false));
        }
    }
    let device = match flow {
        Flow::Input => host.default_input_device(),
        Flow::Output => host.default_output_device(),
    }
    .ok_or("No audio device is available.")?;
    Ok((device, selected.is_some()))
}

/// CPAL route-following and scheduling notices leave an otherwise active stream intact.
pub fn stream_needs_reopen(kind: cpal::ErrorKind) -> bool {
    !matches!(
        kind,
        cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::RealtimeDenied | cpal::ErrorKind::Xrun
    )
}
