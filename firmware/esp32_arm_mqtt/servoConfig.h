#ifndef SERVO_CONFIG_H
#define SERVO_CONFIG_H

#include "config.h"
#include <Arduino.h>

#if defined(ARDUINO_ARCH_ESP32)
// Built-in ESP32 servo driver using hardware LEDC PWM.
// Works across all ESP32 variants (ESP32, ESP32-S3, ESP32-C3, ESP32-S2)
// and all ESP32 Arduino Core versions (2.x, 3.x, 4.x) without external library dependencies,
// resolving the fatal 'driver/mcpwm.h' error on modern ESP-IDF v5/Core 3.x/4.x.
class ESP32ServoDriver
{
private:
  int _pin {-1};
  int _channel {-1};
  static int _nextChannel;
  static constexpr int MIN_PULSE_WIDTH {544};   // [microseconds]
  static constexpr int MAX_PULSE_WIDTH {2400};  // [microseconds]
  static constexpr int PWM_FREQ        {50};    // 50 Hz standard servo frequency
  static constexpr int PWM_RES         {14};    // 14-bit resolution
  static constexpr uint32_t PWM_MAX    {16383}; // (1 << 14) - 1

  int _minUs {MIN_PULSE_WIDTH};
  int _maxUs {MAX_PULSE_WIDTH};
  int _currentUs {1500}; // Neutral center 90 degrees

  uint32_t usToDuty(int us) const;

public:
  ESP32ServoDriver();
  void attach(int pin, int min_us = MIN_PULSE_WIDTH, int max_us = MAX_PULSE_WIDTH);
  void write(int angle);
  void writeMicroseconds(int us);
  int read() const;
  bool attached() const;
  void detach();
};

using Servo = ESP32ServoDriver;

#else
  #include <Servo.h>
#endif

enum ServoRot
{
  Normal,
  Reverse
};

class ServoConfig
{
private:
  Servo servoObj;
  const int pin {};
  int min_angle {Config::MIN_SERVO_ANGLE};
  int max_angle {Config::MAX_SERVO_ANGLE};
  ServoRot rot  {ServoRot::Normal};

public:
  ServoConfig(int pin, ServoRot rot = ServoRot::Normal, int min_angle = Config::MIN_SERVO_ANGLE, int max_angle = Config::MAX_SERVO_ANGLE);
  void begin(int angle = Config::REST_ANGLE);
  void write(int angle);
  int getMinAngle() const;
  int getMaxAngle() const;
  int getPin() const;
};

#endif