"""Update only the marked gallery after all three Chromium images exist."""
from pathlib import Path

gallery = """![InferMesh dashboard with live simulation traffic](docs/screenshots/traffic.png)

<details>
<summary><strong>Open the failover inspector and mobile dashboard</strong></summary>

![Request inspector after pausing Atlas](docs/screenshots/failover.png)

<img src="docs/screenshots/mobile.png" width="320" alt="InferMesh dashboard on a narrow viewport">

</details>"""


def inject(source):
    start = "<!-- browser-gallery:start -->"
    end = "<!-- browser-gallery:end -->"
    if source.count(start) != 1 or source.count(end) != 1:
        raise ValueError("Expected exactly one browser gallery")
    first, rest = source.split(start)
    _, last = rest.split(end)
    return first + start + "\n\n" + gallery + "\n\n" + end + last


if __name__ == "__main__":
    for name in ("traffic", "failover", "mobile"):
        image = Path("docs/screenshots") / (name + ".png")
        with image.open("rb") as data:
            if data.read(8) != b"\x89PNG\r\n\x1a\n":
                raise ValueError(f"Invalid screenshot {image}")
    readme = Path("README.md")
    readme.write_text(inject(readme.read_text(encoding="utf-8")), encoding="utf-8")
