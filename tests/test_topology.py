from datetime import datetime
import uuid
import pytest
from sqlmodel import select

from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.db.topology import (
    TopologyApplication,
    TopologyApplicationDtoIn,
    TopologyService,
    TopologyServiceDependency,
    TopologyServiceDtoIn,
)
from keep.topologies.topologies_service import (
    TopologiesService,
    ApplicationNotFoundException,
    InvalidApplicationDataException,
    ServiceNotFoundException,
)
from keep.api.models.db.alert import Incident
from keep.api.models.db.incident import IncidentStatus
from keep.topologies.topology_processor import TopologyProcessor
from tests.fixtures.client import setup_api_key, client, test_app  # noqa: F401


VALID_API_KEY = "valid_api_key"


def create_service(db_session, tenant_id, id):
    service = TopologyService(
        tenant_id=tenant_id,
        service="test_service_" + id,
        display_name=id,
        repository="test_repository",
        tags=["test_tag"],
        description="test_description",
        team="test_team",
        email="test_email",
        slack="test_slack",
        updated_at=datetime.now(),
    )
    db_session.add(service)
    db_session.commit()
    return service


def test_get_all_topology_data(db_session):
    service_1 = create_service(db_session, SINGLE_TENANT_UUID, "1")
    service_2 = create_service(db_session, SINGLE_TENANT_UUID, "2")

    result = TopologiesService.get_all_topology_data(SINGLE_TENANT_UUID, db_session)
    # We have no dependencies, so we should not return any services
    assert len(result) == 0

    dependency = TopologyServiceDependency(
        service_id=service_1.id,
        depends_on_service_id=service_2.id,
        updated_at=datetime.now(),
    )
    db_session.add(dependency)
    db_session.commit()

    result = TopologiesService.get_all_topology_data(SINGLE_TENANT_UUID, db_session)
    assert len(result) == 1
    assert result[0].service == "test_service_1"

    result = TopologiesService.get_all_topology_data(
        SINGLE_TENANT_UUID, db_session, include_empty_deps=True
    )
    assert len(result) == 2
    assert result[0].service == "test_service_1"
    assert result[1].service == "test_service_2"


def test_get_applications_by_tenant_id(db_session):
    service_1 = create_service(db_session, SINGLE_TENANT_UUID, "1")
    service_2 = create_service(db_session, SINGLE_TENANT_UUID, "2")
    application_1 = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID,
        name="Test Application",
        services=[service_1, service_2],
    )
    application_2 = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID,
        name="Test Application 2",
        services=[service_1],
    )
    db_session.add(application_1)
    db_session.add(application_2)
    db_session.commit()

    result = TopologiesService.get_applications_by_tenant_id(
        SINGLE_TENANT_UUID, db_session
    )
    assert len(result) == 2
    assert result[0].name == "Test Application"
    assert len(result[0].services) == 2
    assert result[1].name == "Test Application 2"
    assert len(result[1].services) == 1

def test_create_application_by_tenant_id(db_session):
    application_dto = TopologyApplicationDtoIn(name="New Application", services=[])

    with pytest.raises(InvalidApplicationDataException):
        TopologiesService.create_application_by_tenant_id(
            SINGLE_TENANT_UUID, application_dto, db_session
        )

    application_dto.services.append(TopologyServiceDtoIn(id=123))
    with pytest.raises(ServiceNotFoundException):
        TopologiesService.create_application_by_tenant_id(
            SINGLE_TENANT_UUID, application_dto, db_session
        )

    application_dto.services = []

    service_1 = create_service(db_session, SINGLE_TENANT_UUID, "1")
    service_2 = create_service(db_session, SINGLE_TENANT_UUID, "2")

    application_dto.services.append(TopologyServiceDtoIn(id=service_1.id))
    application_dto.services.append(TopologyServiceDtoIn(id=service_2.id))

    result = TopologiesService.create_application_by_tenant_id(
        SINGLE_TENANT_UUID, application_dto, db_session
    )
    assert result.name == "New Application"

    result = TopologiesService.get_applications_by_tenant_id(
        SINGLE_TENANT_UUID, db_session
    )
    print(result)
    assert len(result) == 1
    assert result[0].name == "New Application"
    assert len(result[0].services) == 2
    assert result[0].services[0].service == "test_service_1"
    assert result[0].services[1].service == "test_service_2"


def test_update_application_by_id(db_session):
    application = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID, name="Old Application"
    )
    db_session.add(application)
    db_session.commit()

    application_dto = TopologyApplicationDtoIn(name="Updated Application", services=[])

    random_uuid = uuid.uuid4()
    with pytest.raises(ApplicationNotFoundException):
        TopologiesService.update_application_by_id(
            SINGLE_TENANT_UUID, random_uuid, application_dto, db_session
        )

    result = TopologiesService.update_application_by_id(
        SINGLE_TENANT_UUID, application.id, application_dto, db_session
    )
    assert result.name == "Updated Application"


def test_delete_application_by_id(db_session):
    application = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID, name="Test Application"
    )
    db_session.add(application)
    db_session.commit()

    TopologiesService.delete_application_by_id(
        SINGLE_TENANT_UUID, application.id, db_session
    )
    result = db_session.exec(
        select(TopologyApplication).where(TopologyApplication.id == application.id)
    ).first()
    assert result is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_get_applications(db_session, client, test_app):
    setup_api_key(
        db_session, VALID_API_KEY, tenant_id=SINGLE_TENANT_UUID, role="webhook"
    )

    service_1 = create_service(db_session, SINGLE_TENANT_UUID, "1")
    service_2 = create_service(db_session, SINGLE_TENANT_UUID, "2")
    service_3 = create_service(db_session, SINGLE_TENANT_UUID, "3")

    application_1 = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID,
        name="Test Application",
        services=[service_1, service_2],
    )
    application_2 = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID,
        name="Test Application 2",
        services=[service_3],
    )
    db_session.add(application_1)
    db_session.add(application_2)
    db_session.commit()

    response = client.get(
        "/topology/applications", headers={"x-api-key": VALID_API_KEY}
    )
    assert response.status_code == 200
    assert len(response.json()) == 2
    assert response.json()[0]["name"] == "Test Application"
    assert response.json()[1]["services"][0]["name"] == "3"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_create_application(db_session, client, test_app):
    setup_api_key(
        db_session, VALID_API_KEY, tenant_id=SINGLE_TENANT_UUID, role="webhook"
    )

    service = create_service(db_session, SINGLE_TENANT_UUID, "1")

    application_data = {"name": "New Application", "services": [{"id": service.id}]}

    response = client.post(
        "/topology/applications",
        json=application_data,
        headers={"x-api-key": VALID_API_KEY},
    )
    assert response.status_code == 200
    assert response.json()["name"] == "New Application"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_update_application(db_session, client, test_app):
    setup_api_key(
        db_session, VALID_API_KEY, tenant_id=SINGLE_TENANT_UUID, role="webhook"
    )

    application = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID, name="Old Application"
    )
    db_session.add(application)
    db_session.commit()

    update_data = {
        "name": "Updated Application",
    }

    random_uuid = uuid.uuid4()
    response = client.put(
        f"/topology/applications/{random_uuid}",
        json=update_data,
        headers={"x-api-key": VALID_API_KEY},
    )
    assert response.status_code == 404

    response = client.put(
        f"/topology/applications/{application.id}",
        json=update_data,
        headers={"x-api-key": VALID_API_KEY},
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Updated Application"

    invalid_update_data = {"name": "Invalid Application", "services": [{"id": "123"}]}

    response = client.put(
        f"/topology/applications/{application.id}",
        json=invalid_update_data,
        headers={"x-api-key": VALID_API_KEY},
    )
    assert response.status_code == 400


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_delete_application(db_session, client, test_app):
    setup_api_key(
        db_session, VALID_API_KEY, tenant_id=SINGLE_TENANT_UUID, role="webhook"
    )
    random_uuid = uuid.uuid4()

    response = client.delete(
        f"/topology/applications/{random_uuid}", headers={"x-api-key": VALID_API_KEY}
    )
    assert response.status_code == 404

    application = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID, name="Test Application"
    )
    db_session.add(application)
    db_session.commit()

    response = client.delete(
        f"/topology/applications/{application.id}", headers={"x-api-key": VALID_API_KEY}
    )
    assert response.status_code == 200
    assert response.json()["message"] == "Application deleted successfully"


def test_clean_before_import(db_session):
    # Setup: Create services, applications, and dependencies for one tenant
    tenant_id = SINGLE_TENANT_UUID

    service_1 = create_service(db_session, tenant_id, "1")
    service_2 = create_service(db_session, tenant_id, "2")

    application = TopologyApplication(
        tenant_id=tenant_id,
        name="Test Application",
        services=[service_1, service_2],
    )
    db_session.add(application)
    db_session.commit()

    dependency = TopologyServiceDependency(
        service_id=service_1.id,
        depends_on_service_id=service_2.id,
        updated_at=datetime.now(),
    )
    db_session.add(dependency)
    db_session.commit()

    # Assert data exists before cleaning
    assert db_session.exec(select(TopologyService).where(TopologyService.tenant_id == tenant_id)).all()
    assert db_session.exec(select(TopologyApplication).where(TopologyApplication.tenant_id == tenant_id)).all()
    assert db_session.exec(select(TopologyServiceDependency)).all()

    # Act: Call the clean_before_import function
    TopologiesService.clean_before_import(tenant_id, db_session)

    # Assert: Ensure all data is deleted for this tenant
    assert not db_session.exec(select(TopologyService).where(TopologyService.tenant_id == tenant_id)).all()
    assert not db_session.exec(select(TopologyApplication).where(TopologyApplication.tenant_id == tenant_id)).all()
    assert not db_session.exec(select(TopologyServiceDependency)).all()


def test_import_to_db(db_session):
    # Setup: Define topology data to import
    tenant_id = SINGLE_TENANT_UUID

    # Do same operation twice - import and re-import
    for i in range(2):
        topology_data = {
            "services": [
                {
                    "id": 1,
                    "service": "test_service_1",
                    "display_name": "Service 1",
                    "tags": ["tag1"],
                    "team": "team1",
                    "email": "test1@example.com",
                },
                {
                    "id": 2,
                    "service": "test_service_2",
                    "display_name": "Service 2",
                    "tags": ["tag2"],
                    "team": "team2",
                    "email": "test2@example.com",
                },
            ],
            "applications": [
                {
                    "name": "Test Application 1",
                    "description": "Application 1 description",
                    "services": [1],
                },
                {
                    "name": "Test Application 2",
                    "description": "Application 2 description",
                    "services": [2],
                },
            ],
            "dependencies": [
                {
                    "service_id": 1,
                    "depends_on_service_id": 2,
                }
            ],
        }

        TopologiesService.import_to_db(topology_data, db_session, tenant_id)

        services = db_session.exec(select(TopologyService).where(TopologyService.tenant_id == tenant_id)).all()
        assert len(services) == 2
        assert services[0].service == "test_service_1"
        assert services[1].service == "test_service_2"

        applications = db_session.exec(select(TopologyApplication).where(TopologyApplication.tenant_id == tenant_id)).all()
        assert len(applications) == 2
        assert applications[0].name == "Test Application 1"
        assert applications[1].name == "Test Application 2"

        dependencies = db_session.exec(select(TopologyServiceDependency)).all()
        assert len(dependencies) == 1
        assert dependencies[0].service_id == 1
        assert dependencies[0].depends_on_service_id == 2


def test_create_application_based_incident_sets_is_predicted(db_session):
    service = create_service(db_session, SINGLE_TENANT_UUID, "1")
    application = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID,
        name="Test App",
        services=[service],
    )
    db_session.add(application)
    db_session.commit()

    processor = TopologyProcessor()
    processor._create_application_based_incident(
        SINGLE_TENANT_UUID, application, {}
    )

    incident = db_session.exec(
        select(Incident).where(Incident.incident_application == application.id)
    ).first()

    assert incident is not None
    assert incident.incident_type == "topology"
    assert incident.is_predicted is True
    assert incident.is_visible is True
    assert incident.is_candidate is False


def test_get_application_based_incident_skips_deleted_incident(db_session):
    """
    Deleting an incident only marks it as deleted; the row keeps its
    incident_application link. _get_application_based_incident must not
    return a deleted incident, or the next alert reuses it instead of
    creating a new one (issue #6732).
    """
    service = create_service(db_session, SINGLE_TENANT_UUID, "1")
    application = TopologyApplication(
        tenant_id=SINGLE_TENANT_UUID,
        name="Test App",
        services=[service],
    )
    db_session.add(application)
    db_session.commit()

    processor = TopologyProcessor()
    processor._create_application_based_incident(SINGLE_TENANT_UUID, application, {})

    incident = db_session.exec(
        select(Incident).where(Incident.incident_application == application.id)
    ).first()
    assert incident is not None

    # Delete marks the incident as deleted but keeps the row.
    incident.status = IncidentStatus.DELETED.value
    db_session.add(incident)
    db_session.commit()

    assert (
        processor._get_application_based_incident(SINGLE_TENANT_UUID, application)
        is None
    )


OTHER_TENANT_ID = "other-tenant"
OTHER_TENANT_API_KEY = "other_tenant_api_key"


def create_manual_service(db_session, tenant_id, id):
    service = create_service(db_session, tenant_id, id)
    service.is_manual = True
    db_session.add(service)
    db_session.commit()
    return service.id


def create_dependency(db_session, service_id, depends_on_service_id):
    dependency = TopologyServiceDependency(
        service_id=service_id,
        depends_on_service_id=depends_on_service_id,
        protocol="http",
    )
    db_session.add(dependency)
    db_session.commit()
    return dependency.id


def get_dependencies(db_session):
    """Read the stored dependencies as plain tuples, bypassing the session cache."""
    db_session.expire_all()
    return [
        (d.id, d.service_id, d.depends_on_service_id, d.protocol)
        for d in db_session.exec(select(TopologyServiceDependency)).all()
    ]


@pytest.fixture
def two_tenants(db_session):
    """Two tenants, each with two manual services, and a dependency in the first."""
    setup_api_key(db_session, VALID_API_KEY, tenant_id=SINGLE_TENANT_UUID)
    setup_api_key(db_session, OTHER_TENANT_API_KEY, tenant_id=OTHER_TENANT_ID)
    own = [create_manual_service(db_session, SINGLE_TENANT_UUID, i) for i in "ab"]
    other = [create_manual_service(db_session, OTHER_TENANT_ID, i) for i in "cd"]
    return own, other, create_dependency(db_session, *own)


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_dependency_of_another_tenant_is_not_found(
    db_session, client, test_app, two_tenants
):
    own, other, dependency_id = two_tenants
    headers = {"x-api-key": OTHER_TENANT_API_KEY}

    response = client.delete(f"/topology/dependency/{dependency_id}", headers=headers)
    assert response.status_code == 404
    assert response.json() == {"detail": "Dependency not found"}

    for update in (
        {"protocol": "changed"},
        {"service_id": other[0], "depends_on_service_id": other[1]},
    ):
        response = client.put(
            "/topology/dependency",
            json={"id": dependency_id, **update},
            headers=headers,
        )
        assert response.status_code == 404
        assert response.json() == {"detail": "Dependency not found"}

    assert get_dependencies(db_session) == [(dependency_id, *own, "http")]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_dependency_cannot_reference_services_of_another_tenant(
    db_session, client, test_app, two_tenants
):
    own, other, dependency_id = two_tenants
    headers = {"x-api-key": VALID_API_KEY}

    for service_id, depends_on_service_id in (
        (own[0], other[0]),
        (other[0], own[0]),
        (other[0], other[1]),
    ):
        services = {
            "service_id": service_id,
            "depends_on_service_id": depends_on_service_id,
        }
        response = client.post("/topology/dependency", json=services, headers=headers)
        assert response.status_code == 404
        assert response.json() == {"detail": "Service not found"}

        response = client.put(
            "/topology/dependency",
            json={"id": dependency_id, **services},
            headers=headers,
        )
        assert response.status_code == 404
        assert response.json() == {"detail": "Service not found"}

    assert get_dependencies(db_session) == [(dependency_id, *own, "http")]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_dependency_lifecycle_within_a_tenant(
    db_session, client, test_app, two_tenants
):
    own, _, dependency_id = two_tenants
    headers = {"x-api-key": VALID_API_KEY}

    response = client.post(
        "/topology/dependency",
        json={"service_id": own[1], "depends_on_service_id": own[0]},
        headers=headers,
    )
    assert response.status_code == 200
    created_id = int(response.json()["id"])

    # A partial update leaves the services as they are.
    response = client.put(
        "/topology/dependency",
        json={"id": created_id, "protocol": "grpc"},
        headers=headers,
    )
    assert response.status_code == 200
    assert get_dependencies(db_session) == [
        (dependency_id, *own, "http"),
        (created_id, own[1], own[0], "grpc"),
    ]

    response = client.delete(f"/topology/dependency/{created_id}", headers=headers)
    assert response.status_code == 200
    response = client.delete(f"/topology/dependency/{created_id}", headers=headers)
    assert response.status_code == 404
    assert response.json() == {"detail": "Dependency not found"}
    assert get_dependencies(db_session) == [(dependency_id, *own, "http")]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_dependency_between_pulled_services_is_still_rejected(
    db_session, client, test_app, two_tenants
):
    own, _, _ = two_tenants
    pulled = create_service(db_session, SINGLE_TENANT_UUID, "pulled").id
    dependency_id = create_dependency(db_session, pulled, own[0])
    headers = {"x-api-key": VALID_API_KEY}

    response = client.post(
        "/topology/dependency",
        json={"service_id": pulled, "depends_on_service_id": own[0]},
        headers=headers,
    )
    assert response.status_code == 404
    assert "pulled services" in response.json()["detail"]

    response = client.delete(f"/topology/dependency/{dependency_id}", headers=headers)
    assert response.status_code == 404
    assert (dependency_id, pulled, own[0], "http") in get_dependencies(db_session)


def test_import_rejects_dependency_on_another_tenants_service(db_session, two_tenants):
    own, _, dependency_id = two_tenants
    topology_data = {
        "services": [{"id": 100, "service": "imported", "display_name": "Imported"}],
        "applications": [],
        "dependencies": [{"service_id": 100, "depends_on_service_id": own[0]}],
    }

    with pytest.raises(ServiceNotFoundException):
        TopologiesService.import_to_db(topology_data, db_session, OTHER_TENANT_ID)

    assert get_dependencies(db_session) == [(dependency_id, *own, "http")]
