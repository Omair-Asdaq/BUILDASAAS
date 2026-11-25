# Pinned Python sandbox with the corpus's upstream dependencies.
#
# The semester corpus extracts real upstream modules verbatim, and the recent issue fixtures import small
# pure-Python packages that upstream ships (typing_inspection, annotated_types, pluggy, iniconfig, six,
# freezegun) or that a vendored application imports (flask -> werkzeug, jinja2, click, itsdangerous,
# blinker). pydantic's `json_schema.py` and `_internal/_fields.py` import the compiled `pydantic_core`
# extension, which the pydantic revision this corpus pins declares as exactly 2.50.0. The default
# `python:3.11-slim` has none of them and the run has `--network none`, so those fixtures would be
# unmeasurable rather than measured. This image pins the dependencies instead of weakening the gate.
#
# Build (the default, 3.11):  docker build -f benchmark/semester/python-sandbox.Dockerfile -t buildasaas-semester-python:3 .
# Build (PEP 695 fixtures):   docker build --build-arg PYTHON_VERSION=3.12 -f benchmark/semester/python-sandbox.Dockerfile -t buildasaas-semester-python:3.12 .
# Use:    SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:3 node benchmark/dist/cli.js discriminate --corpus semester
ARG PYTHON_VERSION=3.11
FROM python:${PYTHON_VERSION}-slim

# Pinned packages the extracted upstream modules import. Kept to what the fixtures need so the image stays
# small and the surface stays honest.
RUN pip install --no-cache-dir \
    'annotated-types==0.7.0' \
    'typing-inspection==0.4.1' \
    'typing_extensions==4.16.0' \
    'pluggy==1.5.0' \
    'iniconfig==2.0.0' \
    'six==1.16.0' \
    'freezegun==1.5.1' \
    'werkzeug==3.1.3' \
    'jinja2==3.1.6' \
    'click==8.1.8' \
    'itsdangerous==2.2.0' \
    'blinker==1.9.0' \
    'pygments==2.18.0' \
    'py==1.11.0' \
    'pydantic-core==2.50.0'

# The suite runs as a throwaway read-only container with only the score root mounted; no workdir files
# are baked in on purpose.
WORKDIR /workspace

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONHASHSEED=0
