Pod::Spec.new do |s|
  s.name = 'WalkTraceScanner'
  s.version = '1.0.0'
  s.summary = 'WalkTrace room geometry and aligned iPhone camera frames'
  s.license = 'MIT'
  s.author = 'Tron3398-AI'
  s.homepage = 'https://github.com/Tron3398-AI/WalkTrace'
  s.source = { :git => 'https://github.com/Tron3398-AI/WalkTrace.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'ARKit', 'RoomPlan', 'CoreImage', 'Network'
  s.static_framework = true
  s.source_files = '**/*.swift'
end
