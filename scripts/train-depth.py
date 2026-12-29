"""Rebuild the small live model offline. Only training requires CPU PyTorch."""
import json
from pathlib import Path
import subprocess
import torch
from torch import nn

root = Path(__file__).resolve().parents[1]
torch.manual_seed(407)
torch.set_num_threads(1)
data = bytearray(subprocess.check_output(["node", "scripts/depth-examples.mjs"], cwd=root))
rows = torch.frombuffer(data, dtype=torch.float32).reshape(-1, 15)
train, test = rows[:-16000], rows[-16000:]
net = nn.Sequential(nn.Linear(12, 12), nn.ReLU(), nn.Linear(12, 8), nn.ReLU(), nn.Linear(8, 2))
optimizer = torch.optim.AdamW(net.parameters(), lr=0.008)


def evaluate(batch):
    confidence, weight = net(batch[:, :12]).sigmoid().unbind(1)
    # Output 1 predicts when a missing center is safe to reconstruct.
    # Output 2 blends the measured center and the local plane to minimize
    # error to the clean range, without flattening steps and fine relief.
    safe, raw, plane = batch[:, 12:].unbind(1)
    missing = batch[:, 9].bool()
    predicted = raw + weight * (plane - raw)
    loss = nn.functional.binary_cross_entropy(confidence[missing], safe[missing])
    return loss + predicted[~missing].square().mean(), confidence, predicted


for epoch in range(30):
    for batch in train[torch.randperm(len(train))].split(1024):
        optimizer.zero_grad()
        loss, _, _ = evaluate(batch)
        loss.backward()
        optimizer.step()
    if epoch == 20:
        optimizer.param_groups[0]["lr"] = 0.002

with torch.no_grad():
    _, confidence, predicted = evaluate(test)
    missing = test[:, 9].bool()
    accepted = missing & (confidence >= 0.82)
    print("Held-out patch count", len(test), "accepted", accepted.sum().item(), "of", missing.sum().item())
    print("Within 10 mm", (test[accepted, 14].abs() <= 1).float().mean().item())
    for name, errors in [("raw", test[:, 13]), ("plane", test[:, 14]), ("learned", predicted)]:
        print(name, "measured MAE (mm)", 10 * errors[~missing].abs().mean().item())
    layers = []
    for layer in net:
        if isinstance(layer, nn.Linear):
            weights = torch.cat((layer.weight, layer.bias[:, None]), dim=1)
            layers.append([[round(v, 7) for v in row] for row in weights.tolist()])
    (root / "hub/depth-weights.json").write_text(json.dumps(layers, indent=2) + "\n")
