# pydantic 13957 — the Python 3.10.0 `ForwardRef` constructor

On Python 3.10.0, `ForwardRef` does not accept `is_class`; `_type_convert` must omit it there.
The acceptance simulates 3.10.0 with a strict `ForwardRef` stub and a fake `sys.version_info`,
requires the conversion to succeed, and checks the `None`/non-string pass-through.
