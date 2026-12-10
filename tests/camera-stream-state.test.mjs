import test from "node:test";
import assert from "node:assert/strict";
import {
  vdoCameraApi,
  trustedCameraMessage,
  vdoVideoEvidence,
} from "../shared/camera-stream-state.mjs";

test("only official VDO origins use the decoded-video iframe API", () => {
  assert.deepEqual(vdoCameraApi("https://vdo.ninja/beta/?view=alpha"), {
    origin: "https://vdo.ninja",
    streamId: "alpha",
  });
  assert.equal(
    vdoCameraApi("https://vdo.ninja.evil.example/?view=alpha"),
    null,
  );
  assert.equal(vdoCameraApi("https://camera.example/watch"), null);
});
test("iframe stream events require both the exact source window and exact origin", () => {
  const frame = {},
    other = {};
  assert.equal(
    trustedCameraMessage(
      { source: frame, origin: "https://vdo.ninja", data: {} },
      frame,
      "https://vdo.ninja",
    ),
    true,
  );
  for (const event of [
    { source: other, origin: "https://vdo.ninja", data: {} },
    { source: frame, origin: "https://other.example", data: {} },
    { source: frame, origin: "https://vdo.ninja", data: null },
  ])
    assert.equal(
      trustedCameraMessage(event, frame, "https://vdo.ninja"),
      false,
    );
});
test("document and connection readiness do not replace evidence of a decoded video track", () => {
  assert.equal(
    vdoVideoEvidence(
      { action: "view-connection", value: true, streamID: "alpha" },
      "alpha",
    ),
    null,
  );
  assert.equal(
    vdoVideoEvidence(
      { action: "video-element-created", value: "videosource_uuid" },
      "alpha",
    ),
    null,
  );
  assert.equal(
    vdoVideoEvidence(
      {
        stats: {
          inbound: { alpha: { audio: { type: "Audio Stream", FPS: 30 } } },
        },
      },
      "alpha",
    ),
    "missing",
  );
  assert.equal(
    vdoVideoEvidence(
      {
        stats: {
          inbound: { alpha: { video: { type: "Video Stream", FPS: 0 } } },
        },
      },
      "alpha",
    ),
    "missing",
  );
  assert.equal(
    vdoVideoEvidence(
      {
        stats: {
          inbound: { alpha: { video: { type: "Video Stream", FPS: 30 } } },
        },
      },
      "alpha",
    ),
    "video",
  );
  assert.equal(
    vdoVideoEvidence(
      {
        stats: {
          inbound: { other: { video: { type: "Video Stream", FPS: 30 } } },
        },
      },
      "alpha",
    ),
    "missing",
  );
  assert.equal(
    vdoVideoEvidence(
      { action: "view-connection", value: false, streamID: "alpha" },
      "alpha",
    ),
    "disconnected",
  );
  assert.equal(
    vdoVideoEvidence(
      { action: "view-connection", value: false, streamID: "other" },
      "alpha",
    ),
    null,
  );
});
