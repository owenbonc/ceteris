"""The runnable Python script every project exports (5.10). Owned by agent I."""

from .contracts import Project


def export_python(project: Project) -> str:
    """A pandas and statsmodels script that rebuilds each run's pipeline and terms from their snapshots and
    re-estimates every run, pinned to the library versions the app uses."""
    raise NotImplementedError("export_python")
