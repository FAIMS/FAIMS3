# Configuration file for the Sphinx documentation builder.
#
# For the full list of built-in configuration values, see the documentation:
# https://www.sphinx-doc.org/en/master/usage/configuration.html

import sys
import os
from pathlib import Path
sys.path.append(str(Path('_ext').resolve()))

# -- Project information -----------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#project-information

project = os.getenv("VITE_APP_LONG_TITLE", "FAIMS")
copyright = "2023, Electronic Field Notebooks Pty Ltd"
author = "Electronic Field Notebooks Pty Ltd"
release = "1.11.0"

# -- General configuration ---------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#general-configuration

extensions = [
    'myst_parser', 
    'screenshot', 
    'sphinx_wagtail_theme', 
    'sphinxcontrib.mermaid',
    ]

templates_path = ["_templates"]
exclude_patterns = ["_build", "Thumbs.db", ".DS_Store", ".venv"]


# GitHub cross support for mermaid
myst_fence_as_directive = ["mermaid"]


# -- Options for HTML output -------------------------------------------------
# https://www.sphinx-doc.org/en/master/usage/configuration.html#options-for-html-output

html_theme = 'sphinx_wagtail_theme'

# These folders are copied to the documentation's HTML output.
html_static_path = ["_static"]

THEME_NAME = os.getenv("VITE_THEME", "default")

# Theme-specific documentation assets.
THEME_CONFIG = {
    "default": {
        "logo": "img/default-logo.png",
        "css": ["css/custom.css"],
    },
    "fieldmark": {
        "logo": "img/fieldmark-logo.png",
        "css": ["css/custom.css"],
    },
    "bssTheme": {
        "logo": "img/bssTheme-logo.png",
        "css": ["css/bss-custom.css"],
    },
}

# Use the default theme configuration if the theme is not recognised.
theme_config = THEME_CONFIG.get(THEME_NAME, THEME_CONFIG["default"])

# Warn if the theme logo has not been copied from the app.
logo_path = Path(__file__).parent / "_static" / theme_config["logo"]
if not logo_path.is_file():
    print(f"Warning: Documentation logo not found: {logo_path}")

html_css_files = theme_config["css"]

# These are options specifically for the Wagtail Theme.
html_theme_options = dict(
    project_name = project + " Documentation",
    logo = theme_config["logo"],
    logo_alt = project,
    logo_height = 59,
    logo_url = "/",
    logo_width = 45,
)

copyright = "2026. FAIMS Project  "
html_show_copyright = True


myst_heading_anchors = 1

myst_enable_extensions = [
    "substitution",
]

NOTEBOOK_NAME = os.getenv("VITE_NOTEBOOK_NAME", "notebook")
DASHBOARD_NAME = os.getenv("VITE_WEB_DOCUMENT_TITLE", "dashboard")

API_URL = os.getenv("VITE_API_URL")
APP_URL = os.getenv("VITE_APP_URL")
WEB_URL = os.getenv("VITE_WEB_URL")
ANDROID_APP_URL = os.getenv("ANDROID_APP_PUBLIC_URL")
IOS_APP_URL = os.getenv("IOS_APP_PUBLIC_URL")


myst_substitutions = {
  "FAIMS": project, # the product name
  "theme": THEME_NAME, # the theme name, used to select screenshots
  "notebook": NOTEBOOK_NAME, # the name of a project (notebook or survey)
  "Notebook": NOTEBOOK_NAME.title(), # variations of the notebook name
  "NOTEBOOK": NOTEBOOK_NAME.upper(),
  "notebooks": NOTEBOOK_NAME + 's',
  "Notebooks": NOTEBOOK_NAME.title() + 's',
  "dashboard": DASHBOARD_NAME, # the name of the web management app
  "Dashboard": DASHBOARD_NAME.title(),
  "API_URL": "<" + API_URL + ">",
  "APP_URL": "<" + APP_URL + ">",
  "WEB_URL": "<" + WEB_URL + ">",
  "IOS_APP_LINK": "<a href=\"" + IOS_APP_URL + "\">" + project + " IOS App</a>",
  "ANDROID_APP_LINK": "<a href=\"" + ANDROID_APP_URL + "\">" + project + " Android App</a>",
}


# -- Macros in image alt text ------------------------------------------------
# MyST expands {{name}} substitutions in the text of a page, but not inside a
# directive's options, so the :alt: of an {image} or {screenshot} kept its
# braces. Once each page is read, the same values are put into image alt
# text; an address value drops the <...> it carries for autolinking.

import re
from docutils import nodes

_MACRO = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")


def _expand_alt_macros(app, doctree):
    """Replace {{name}} in every image's alt text with its substitution."""

    def value(match):
        text = str(myst_substitutions.get(match.group(1), match.group(0)))
        if text.startswith("<") and text.endswith(">"):
            text = text[1:-1]
        return text

    # findall replaced traverse in docutils 0.18
    find = getattr(doctree, "findall", doctree.traverse)
    for image in find(nodes.image):
        if "alt" in image:
            image["alt"] = _MACRO.sub(value, image["alt"])


def setup(app):
    app.connect("doctree-read", _expand_alt_macros)
