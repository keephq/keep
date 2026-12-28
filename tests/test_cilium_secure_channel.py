from concurrent import futures
from unittest.mock import MagicMock, patch

import grpc
import pytest

from keep.providers.cilium_provider.secure_channel import (
    DEFAULT_MAX_RECEIVE_MESSAGE_LENGTH,
    TOPOLOGY_FLOW_FIELD_MASK,
    build_cilium_channel,
    iter_cilium_flows,
)

PATCH_GRPC = "keep.providers.cilium_provider.secure_channel.grpc"
DEFAULT_OPTIONS = [("grpc.max_receive_message_length", DEFAULT_MAX_RECEIVE_MESSAGE_LENGTH)]


def test_insecure_channel_when_tls_disabled():
    with patch(PATCH_GRPC) as mock_grpc:
        channel = build_cilium_channel("localhost:4245", use_tls=False)
        mock_grpc.insecure_channel.assert_called_once_with(
            "localhost:4245", options=DEFAULT_OPTIONS
        )
        mock_grpc.secure_channel.assert_not_called()
        assert channel is mock_grpc.insecure_channel.return_value


def test_mutual_tls_passes_encoded_pem():
    with patch(PATCH_GRPC) as mock_grpc:
        channel = build_cilium_channel(
            "relay:4245",
            use_tls=True,
            ca_certificate="CA_PEM",
            client_certificate="CERT_PEM",
            client_key="KEY_PEM",
        )
        mock_grpc.ssl_channel_credentials.assert_called_once_with(
            root_certificates=b"CA_PEM",
            certificate_chain=b"CERT_PEM",
            private_key=b"KEY_PEM",
        )
        mock_grpc.secure_channel.assert_called_once_with(
            "relay:4245",
            mock_grpc.ssl_channel_credentials.return_value,
            options=DEFAULT_OPTIONS,
        )
        mock_grpc.insecure_channel.assert_not_called()
        assert channel is mock_grpc.secure_channel.return_value


def test_server_only_tls_omits_client_material():
    with patch(PATCH_GRPC) as mock_grpc:
        build_cilium_channel("relay:4245", use_tls=True, ca_certificate="CA_PEM")
        mock_grpc.ssl_channel_credentials.assert_called_once_with(
            root_certificates=b"CA_PEM",
            certificate_chain=None,
            private_key=None,
        )


def test_tls_without_ca_uses_system_trust():
    with patch(PATCH_GRPC) as mock_grpc:
        build_cilium_channel("relay:4245", use_tls=True)
        mock_grpc.ssl_channel_credentials.assert_called_once_with(
            root_certificates=None,
            certificate_chain=None,
            private_key=None,
        )


def test_custom_and_unlimited_max_receive_message_length():
    with patch(PATCH_GRPC) as mock_grpc:
        build_cilium_channel("localhost:4245", max_receive_message_length=-1)
        mock_grpc.insecure_channel.assert_called_once_with(
            "localhost:4245", options=[("grpc.max_receive_message_length", -1)]
        )

    with pytest.raises(ValueError, match="max_receive_message_length"):
        build_cilium_channel("localhost:4245", max_receive_message_length=0)

    with pytest.raises(ValueError, match="max_receive_message_length"):
        build_cilium_channel("localhost:4245", max_receive_message_length=-2)


def test_channel_receives_message_larger_than_4mib_default():
    """Regression test for #5517: gRPC default 4 MiB cap rejects large Hubble payloads."""
    large_payload = b"x" * (5 * 1024 * 1024)

    class _LargePayloadHandler(grpc.GenericRpcHandler):
        def service(self, handler_call_details):
            if handler_call_details.method == "/test.Hubble/GetLarge":
                return grpc.unary_unary_rpc_method_handler(
                    lambda req, ctx: large_payload
                )
            return None

    server = grpc.server(
        futures.ThreadPoolExecutor(max_workers=2),
        options=[("grpc.max_send_message_length", 16 * 1024 * 1024)],
    )
    server.add_generic_rpc_handlers((_LargePayloadHandler(),))
    port = server.add_insecure_port("127.0.0.1:0")
    server.start()
    try:
        with build_cilium_channel(f"127.0.0.1:{port}", use_tls=False) as channel:
            rpc = channel.unary_unary("/test.Hubble/GetLarge")
            assert len(rpc(b"")) == len(large_payload)
    finally:
        server.stop(grace=0)


def test_topology_field_mask_matches_flow_proto_fields():
    from google.protobuf import any_pb2, field_mask_pb2, timestamp_pb2, wrappers_pb2  # noqa: F401
    import keep.providers.cilium_provider.grpc.flow.flow_pb2 as flow_pb2

    flow_fields = set(flow_pb2.Flow.DESCRIPTOR.fields_by_name.keys())
    assert set(TOPOLOGY_FLOW_FIELD_MASK).issubset(flow_fields)


def test_iter_cilium_flows_streams_with_field_mask_lazily():
    consumed = []

    def _stream():
        for i in range(3):
            consumed.append(i)
            yield f"flow-{i}"

    stub = MagicMock()
    stub.GetFlows.return_value = _stream()

    it = iter_cilium_flows(stub, number=500)
    first = next(it)
    assert first == "flow-0"
    # Confirm lazy streaming (the rest of the stream has not been buffered yet)
    assert consumed == [0]
    assert list(it) == ["flow-1", "flow-2"]

    stub.GetFlows.assert_called_once()
    req = stub.GetFlows.call_args.args[0]
    assert req.number == 500
    assert list(req.field_mask.paths) == list(TOPOLOGY_FLOW_FIELD_MASK)


class _FakeRpcError(grpc.RpcError):
    def __init__(self, status_code: grpc.StatusCode):
        super().__init__()
        self._code = status_code

    def code(self):
        return self._code


def test_iter_cilium_flows_falls_back_when_field_mask_unsupported():
    def _unsupported_stream():
        raise _FakeRpcError(grpc.StatusCode.INVALID_ARGUMENT)
        yield  # pragma: no cover

    stub = MagicMock()
    stub.GetFlows.side_effect = [_unsupported_stream(), iter(["flow-fallback"])]

    results = list(iter_cilium_flows(stub, number=250))
    assert results == ["flow-fallback"]
    assert stub.GetFlows.call_count == 2
    first_req = stub.GetFlows.call_args_list[0].args[0]
    second_req = stub.GetFlows.call_args_list[1].args[0]
    assert list(first_req.field_mask.paths) == list(TOPOLOGY_FLOW_FIELD_MASK)
    assert list(second_req.field_mask.paths) == []


def test_iter_cilium_flows_propagates_non_field_mask_errors():
    def _unavailable_stream():
        raise _FakeRpcError(grpc.StatusCode.UNAVAILABLE)
        yield  # pragma: no cover

    stub = MagicMock()
    stub.GetFlows.return_value = _unavailable_stream()

    with pytest.raises(_FakeRpcError):
        list(iter_cilium_flows(stub))
    assert stub.GetFlows.call_count == 1


def test_iter_cilium_flows_does_not_retry_after_yielding():
    def _partial_stream():
        yield "flow-0"
        raise _FakeRpcError(grpc.StatusCode.INVALID_ARGUMENT)

    stub = MagicMock()
    stub.GetFlows.return_value = _partial_stream()

    it = iter_cilium_flows(stub)
    assert next(it) == "flow-0"
    with pytest.raises(_FakeRpcError):
        next(it)
    assert stub.GetFlows.call_count == 1
