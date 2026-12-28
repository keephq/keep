import logging
from collections.abc import Iterator

import grpc

DEFAULT_MAX_RECEIVE_MESSAGE_LENGTH = 64 * 1024 * 1024  # 64 MiB

TOPOLOGY_FLOW_FIELD_MASK = (
    "source",
    "destination",
    "IP",
    "l4",
    "node_labels",
)


def build_cilium_channel(
    endpoint: str,
    use_tls: bool = False,
    ca_certificate: str = "",
    client_certificate: str = "",
    client_key: str = "",
    max_receive_message_length: int = DEFAULT_MAX_RECEIVE_MESSAGE_LENGTH,
) -> grpc.Channel:
    """Build a gRPC channel to the Hubble relay, secured with TLS when enabled.

    When use_tls is set, the connection uses TLS; supplying client_certificate and
    client_key enables mutual TLS, and ca_certificate verifies the server (falling
    back to the system trust store when omitted).
    """
    if max_receive_message_length == 0 or max_receive_message_length < -1:
        raise ValueError(
            "max_receive_message_length must be a positive integer or -1 for unlimited"
        )
    options = [("grpc.max_receive_message_length", max_receive_message_length)]
    if not use_tls:
        return grpc.insecure_channel(endpoint, options=options)
    credentials = grpc.ssl_channel_credentials(
        root_certificates=ca_certificate.encode() if ca_certificate else None,
        certificate_chain=client_certificate.encode() if client_certificate else None,
        private_key=client_key.encode() if client_key else None,
    )
    return grpc.secure_channel(endpoint, credentials, options=options)


def iter_cilium_flows(
    stub,
    *,
    number: int = 1000,
    use_field_mask: bool = True,
    logger: logging.Logger | None = None,
) -> Iterator:
    """Stream Hubble flows lazily with a topology field mask to reduce payload size.

    Falls back to an unmasked request if an older Hubble relay rejects field_mask
    with INVALID_ARGUMENT or UNIMPLEMENTED before returning any flow.
    """
    from google.protobuf import (  # noqa: F401
        any_pb2,
        field_mask_pb2,
        timestamp_pb2,
        wrappers_pb2,
    )
    import keep.providers.cilium_provider.grpc.flow.flow_pb2  # noqa: F401
    import keep.providers.cilium_provider.grpc.relay.relay_pb2  # noqa: F401
    from keep.providers.cilium_provider.grpc.observer_pb2 import (
        FlowFilter,
        GetFlowsRequest,
    )

    def _build_request(apply_mask: bool) -> GetFlowsRequest:
        kwargs = {
            "number": number,
            "whitelist": [FlowFilter(source_pod={}, destination_pod={})],
        }
        if apply_mask:
            kwargs["field_mask"] = field_mask_pb2.FieldMask(
                paths=list(TOPOLOGY_FLOW_FIELD_MASK)
            )
        return GetFlowsRequest(**kwargs)

    yielded = False
    try:
        for response in stub.GetFlows(_build_request(use_field_mask)):
            yielded = True
            yield response
    except grpc.RpcError as exc:
        if (
            use_field_mask
            and not yielded
            and exc.code()
            in (grpc.StatusCode.INVALID_ARGUMENT, grpc.StatusCode.UNIMPLEMENTED)
        ):
            if logger is not None:
                logger.warning(
                    "Hubble relay rejected GetFlows field_mask; retrying without field_mask"
                )
            yield from stub.GetFlows(_build_request(False))
            return
        raise
