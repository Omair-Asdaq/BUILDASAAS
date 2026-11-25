# Pinned Python sandbox with the corpus's upstream dependencies.
#
# The semester corpus extracts real upstream modules verbatim, and the recent issue fixtures import small
# pure-Python packages that upstream ships (typing_inspection, annotated_types, pluggy, iniconfig, six,
# freezegun) or that a vendored application imports (flask -> werkzeug, jinja2, click, itsdangerous,
# blinker). The default `python:3.11-slim` has none of them and the run has `--network none`, so those
# fixtures would be unmeasurable rather than measured. This image pins the dependencies instead of
# weakening the gate.
#
# Build:  docker build -f benchmark/semester/python-sandbox.Dockerfile -t buildasaas-semester-python:1 .
# Use:    SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:1 node benchmark/dist/cli.js discriminate --corpus semester
FROM python:3.11-slim

# Pinned, pure-Python packages the extracted upstream modules import. Kept to what the fixtures need so the
# image stays small and the surface stays honest.
RUN pip install --no-cache-dir \
    'annotated-types==0.7.0' \
    'typing-inspection==0.4.1' \
    'typing_extensions==4.12.2' \
    'pluggy==1.5.0' \
    'iniconfig==2.0.0' \
    'six==1.16.0' \
    'freezegun==1.5.1' \
    'werkzeug==3.1.3' \
    'jinja2==3.1.6' \
    'click==8.1.8' \
    'itsdangerous==2.2.0' \
    'blinker==1.9.0'

# The suite runs as a throwaway read-only container with only the score root mounted; no workdir files
# are baked in on purpose.
WORKDIR /workspace

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONHASHSEED=0
