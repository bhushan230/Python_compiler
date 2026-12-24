// Built-in code snippets for the snippets modal. Each snippet can be inserted
// as a new notebook cell or copied to the clipboard.

export const SNIPPETS = [
  {
    id: 'read-csv',
    title: 'Read a CSV with pandas',
    category: 'Data',
    description: 'Load a workspace CSV into a DataFrame and show the first rows.',
    code: `import pandas as pd

df = pd.read_csv("data/sample.csv")
df.head()`,
  },
  {
    id: 'plot-line',
    title: 'Line chart with Matplotlib',
    category: 'Plots',
    description: 'Simple x/y line plot with labels and grid.',
    code: `import matplotlib.pyplot as plt

x = [1, 2, 3, 4, 5]
y = [2, 4, 3, 5, 4]
plt.figure(figsize=(6, 3.5))
plt.plot(x, y, marker="o")
plt.title("My chart")
plt.xlabel("x")
plt.ylabel("y")
plt.grid(True, alpha=0.3)
plt.show()`,
  },
  {
    id: 'plot-hist',
    title: 'Histogram from NumPy',
    category: 'Plots',
    description: 'Random normal sample rendered as a histogram.',
    code: `import numpy as np
import matplotlib.pyplot as plt

data = np.random.default_rng(0).normal(size=500)
plt.figure(figsize=(6, 3.5))
plt.hist(data, bins=24)
plt.title("Histogram")
plt.show()`,
  },
  {
    id: 'numpy-array',
    title: 'NumPy array basics',
    category: 'Data',
    description: 'Create arrays, reshape and compute summary statistics.',
    code: `import numpy as np

arr = np.arange(12).reshape(3, 4)
print("shape:", arr.shape)
print("mean:", arr.mean())
print("column sums:", arr.sum(axis=0))`,
  },
  {
    id: 'requests-api',
    title: 'Fetch JSON from an API',
    category: 'Web',
    description: 'Uses requests (installed automatically from PyPI on first run).',
    code: `import requests

resp = requests.get("https://api.github.com/repos/python/cpython", timeout=10)
print(resp.status_code)
print(resp.json().get("description"))`,
  },
  {
    id: 'train-sklearn',
    title: 'Train a scikit-learn model',
    category: 'Machine learning',
    description: 'Fit a small classifier and report accuracy.',
    code: `from sklearn.datasets import load_iris
from sklearn.model_selection import train_test_split
from sklearn.ensemble import RandomForestClassifier

X, y = load_iris(return_X_y=True)
X_train, X_test, y_train, y_test = train_test_split(X, y, random_state=0)
model = RandomForestClassifier(random_state=0).fit(X_train, y_train)
print("accuracy:", round(model.score(X_test, y_test), 3))`,
  },
  {
    id: 'read-file',
    title: 'Read a workspace text file',
    category: 'Files',
    description: 'Open a file from the sidebar using a relative path.',
    code: `with open("notes.txt", encoding="utf-8") as fh:
    print(fh.read()[:400])`,
  },
  {
    id: 'write-file',
    title: 'Write a workspace file',
    category: 'Files',
    description: 'Files created from Python appear in the sidebar after the cell runs.',
    code: `with open("output.txt", "w", encoding="utf-8") as fh:
    fh.write("Hello from Python!\\n")

print(open("output.txt", encoding="utf-8").read())`,
  },
  {
    id: 'input-prompt',
    title: 'Ask for input()',
    category: 'Basics',
    description: 'Shows an inline input box under the cell while the runtime waits.',
    code: `name = input("Your name: ")
print(f"Hello, {name}!")`,
  },
  {
    id: 'dict-loop',
    title: 'Dictionary loop',
    category: 'Basics',
    description: 'Iterate over a dictionary and format output.',
    code: `scores = {"Ada": 98, "Linus": 91, "Grace": 95}
for name, score in sorted(scores.items(), key=lambda item: -item[1]):
    print(f"{name:8} {score}")`,
  },
  {
    id: 'datetime-now',
    title: 'Current date and time',
    category: 'Basics',
    description: 'Format the current time in the browser runtime.',
    code: `from datetime import datetime

now = datetime.now()
print(now.strftime("%Y-%m-%d %H:%M:%S"))`,
  },
  {
    id: 'async-sleep',
    title: 'Async function',
    category: 'Basics',
    description: 'Top-level await works directly inside cells.',
    code: `import asyncio

async def work():
    await asyncio.sleep(0.1)
    return "done"

print(await work())`,
  },
  {
    id: 'sympy-solve',
    title: 'Solve an equation with SymPy',
    category: 'Math',
    description: 'Symbolic solution of x^2 - 4 = 0.',
    code: `import sympy as sp

x = sp.symbols("x")
print(sp.solve(x**2 - 4, x))`,
  },
  {
    id: 'matplotlib-subplots',
    title: 'Two-panel figure',
    category: 'Plots',
    description: 'Subplots with a shared figure.',
    code: `import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(0, 2 * np.pi, 200)
fig, axes = plt.subplots(1, 2, figsize=(8, 3))
axes[0].plot(x, np.sin(x))
axes[0].set_title("sin")
axes[1].plot(x, np.cos(x))
axes[1].set_title("cos")
plt.tight_layout()
plt.show()`,
  },
];
